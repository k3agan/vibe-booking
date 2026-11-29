'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  Container,
  Typography,
  Box,
  Card,
  CardContent,
  Button,
  TextField,
  Alert,
  CircularProgress,
  Chip,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Divider,
  Grid,
  MenuItem,
} from '@mui/material';
import {
  Search as SearchIcon,
  Edit as EditIcon,
  Cancel as CancelIcon,
  Event as EventIcon,
  CheckCircle as CheckCircleIcon,
  Email as EmailIcon,
  CreditCard as CreditCardIcon,
} from '@mui/icons-material';
import { loadStripe, Stripe } from '@stripe/stripe-js';
import { CardElement, Elements, useElements, useStripe } from '@stripe/react-stripe-js';
import { formatBookingTime, formatCalendarDate } from '@/lib/date-display';
import { calculateSelfServiceRefund, SelfServiceRefundQuote } from '@/lib/cancellation-policy';
import type { ModificationQuote } from '@/lib/modification-policy';

interface Booking {
  id: string;
  booking_ref: string;
  customer_name: string;
  customer_email: string;
  event_type: string;
  selected_date: string;
  start_time: string;
  end_time: string;
  guest_count: number;
  calculated_price: number;
  booking_type: string;
  duration: number;
  status: string;
  payment_status?: string;
  comped?: boolean | null;
  created_at: string;
  cancelled_at?: string | null;
  refund_amount?: number | null;
  damage_deposit_amount?: number | null;
  damage_deposit_authorization_status?: string | null;
}

interface CancelResult {
  bookingRef: string;
  refundRail: 'stripe' | 'etransfer' | 'none';
  refundAmount: number | null;
  pendingETransferRefundAmount: number | null;
  cancellationFee: number;
  damageDepositReleased: boolean;
  message: string;
}

interface ServerModifyQuote extends ModificationQuote {
  refundRail: 'stripe' | 'etransfer' | 'none';
}

interface ModifyResult {
  booking: Booking;
  chargedAmount: number;
  refundedAmount: number;
  pendingETransferAmount: number;
  message: string;
}

interface CardUpdateBookingInfo {
  bookingRef: string;
  customerName: string;
  selectedDate: string;
  startTime: string;
  endTime: string;
  damageDepositAmount: number;
}

type CancelStep = 'review' | 'verify' | 'done';
type ModifyStep = 'select' | 'verify' | 'done';

const CARD_ELEMENT_OPTIONS = {
  style: {
    base: {
      fontSize: '16px',
      color: '#1f2937',
      '::placeholder': { color: '#9ca3af' },
    },
    invalid: { color: '#dc2626' },
  },
};

const START_TIME_OPTIONS: Array<{ value: string; label: string }> = (() => {
  const opts: Array<{ value: string; label: string }> = [];
  for (let h = 8; h <= 21; h++) {
    for (const m of [0, 30]) {
      if (h === 21 && m === 30) continue;
      const val = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      opts.push({ value: val, label: formatBookingTime(val) });
    }
  }
  return opts;
})();

function CardUpdateStripeForm({
  token,
  clientSecret,
  depositAmount,
  onSuccess,
}: {
  token: string;
  clientSecret: string;
  depositAmount: number;
  onSuccess: (msg: string) => void;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stripe || !elements) return;
    const cardElement = elements.getElement(CardElement);
    if (!cardElement) return;

    setSubmitting(true);
    setError(null);
    try {
      const setupResult = await stripe.confirmCardSetup(clientSecret, {
        payment_method: { card: cardElement },
      });
      if (setupResult.error) {
        setError(setupResult.error.message || 'Card could not be verified. Please try a different card.');
        return;
      }
      const setupIntentId = setupResult.setupIntent?.id;
      if (!setupIntentId) {
        setError('Could not read saved card reference. Please try again.');
        return;
      }

      const confirmResp = await fetch('/api/my-bookings/update-card/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, setupIntentId }),
      });
      const confirmData = await confirmResp.json();
      if (!confirmResp.ok || !confirmData.success) {
        setError(confirmData.message || 'Could not authorize deposit hold on this card.');
        return;
      }
      onSuccess(confirmData.message);
    } catch {
      setError('Network error updating card. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit}>
      {error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {error}
        </Alert>
      )}
      <Box
        sx={{
          p: 2,
          border: '1px solid',
          borderColor: 'divider',
          borderRadius: 1,
          bgcolor: 'background.paper',
          mb: 2,
        }}
      >
        <CardElement options={CARD_ELEMENT_OPTIONS} />
      </Box>
      <Button
        type="submit"
        variant="contained"
        color="primary"
        fullWidth
        disabled={!stripe || submitting}
        startIcon={submitting ? <CircularProgress size={18} color="inherit" /> : <CreditCardIcon />}
      >
        {submitting
          ? 'Authorizing Hold...'
          : `Save Card & Authorize $${depositAmount.toFixed(2)} CAD Deposit Hold`}
      </Button>
    </form>
  );
}

function ModifyUpgradeCardForm({
  clientSecret,
  chargeAmount,
  code,
  submitting,
  onStartSubmit,
  onPaymentError,
  onPaymentSucceeded,
}: {
  clientSecret: string;
  chargeAmount: number;
  code: string;
  submitting: boolean;
  onStartSubmit: () => void;
  onPaymentError: (msg: string) => void;
  onPaymentSucceeded: (paymentIntentId: string) => Promise<void>;
}) {
  const stripe = useStripe();
  const elements = useElements();

  const handlePayAndConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stripe || !elements) return;
    const cleanedCode = code.trim();
    if (!/^\d{6}$/.test(cleanedCode)) {
      onPaymentError('Please enter the 6-digit verification code from your email before paying.');
      return;
    }
    const cardElement = elements.getElement(CardElement);
    if (!cardElement) return;

    onStartSubmit();
    try {
      const paymentResult = await stripe.confirmCardPayment(clientSecret, {
        payment_method: { card: cardElement },
      });
      if (paymentResult.error) {
        onPaymentError(paymentResult.error.message || 'Card payment failed. Please check your card details.');
        return;
      }
      if (paymentResult.paymentIntent?.status !== 'succeeded') {
        onPaymentError('Payment was not completed. Please try again.');
        return;
      }
      await onPaymentSucceeded(paymentResult.paymentIntent.id);
    } catch {
      onPaymentError('Network error processing payment. Please check your email before retrying.');
    }
  };

  return (
    <form onSubmit={handlePayAndConfirm}>
      <Typography variant="subtitle2" gutterBottom sx={{ mt: 2 }}>
        Pay Price Difference (${chargeAmount.toFixed(2)} CAD)
      </Typography>
      <Box
        sx={{
          p: 2,
          border: '1px solid',
          borderColor: 'divider',
          borderRadius: 1,
          bgcolor: 'background.paper',
          mb: 2,
        }}
      >
        <CardElement options={CARD_ELEMENT_OPTIONS} />
      </Box>
      <Button
        type="submit"
        variant="contained"
        color="primary"
        fullWidth
        disabled={!stripe || submitting || code.trim().length !== 6}
      >
        {submitting ? 'Processing Payment & Updating...' : `Pay $${chargeAmount.toFixed(2)} CAD & Confirm Change`}
      </Button>
    </form>
  );
}

export default function MyBookingsPage() {
  const [email, setEmail] = useState('');
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [selectedBooking, setSelectedBooking] = useState<Booking | null>(null);
  const [resendingRef, setResendingRef] = useState<string | null>(null);

  // 24-hour card update state (?updateCard=<token>)
  const [cardUpdateToken, setCardUpdateToken] = useState<string | null>(null);
  const [cardUpdateLoading, setCardUpdateLoading] = useState(false);
  const [cardUpdateError, setCardUpdateError] = useState<string | null>(null);
  const [cardUpdateClientSecret, setCardUpdateClientSecret] = useState<string | null>(null);
  const [cardUpdatePublishableKey, setCardUpdatePublishableKey] = useState<string | null>(null);
  const [cardUpdateBooking, setCardUpdateBooking] = useState<CardUpdateBookingInfo | null>(null);
  const [cardUpdateSuccess, setCardUpdateSuccess] = useState<string | null>(null);

  const cardUpdateStripePromise = useMemo<Promise<Stripe | null> | null>(
    () => (cardUpdatePublishableKey ? loadStripe(cardUpdatePublishableKey) : null),
    [cardUpdatePublishableKey]
  );

  // Self-service modification dialog state
  const [modifyDialogOpen, setModifyDialogOpen] = useState(false);
  const [modifyStep, setModifyStep] = useState<ModifyStep>('select');
  const [modDate, setModDate] = useState('');
  const [modType, setModType] = useState<'hourly' | 'fullday'>('hourly');
  const [modStartTime, setModStartTime] = useState('12:00');
  const [modDuration, setModDuration] = useState(2);
  const [modQuote, setModQuote] = useState<ServerModifyQuote | null>(null);
  const [modAvailable, setModAvailable] = useState<boolean | null>(null);
  const [modQuoteLoading, setModQuoteLoading] = useState(false);
  const [modSubmitting, setModSubmitting] = useState(false);
  const [modError, setModError] = useState<string | null>(null);
  const [modToken, setModToken] = useState('');
  const [modCode, setModCode] = useState('');
  const [modPaymentClientSecret, setModPaymentClientSecret] = useState<string | null>(null);
  const [modPublishableKey, setModPublishableKey] = useState<string | null>(null);
  const [modResult, setModResult] = useState<ModifyResult | null>(null);

  const modStripePromise = useMemo<Promise<Stripe | null> | null>(
    () => (modPublishableKey ? loadStripe(modPublishableKey) : null),
    [modPublishableKey]
  );

  // Self-service cancellation dialog state
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [cancelStep, setCancelStep] = useState<CancelStep>('review');
  const [cancelReason, setCancelReason] = useState('');
  const [cancelToken, setCancelToken] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
  const [serverPolicy, setServerPolicy] = useState<(SelfServiceRefundQuote & { refundRail: 'stripe' | 'etransfer' | 'none' }) | null>(null);
  const [cancelSubmitting, setCancelSubmitting] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [cancelResult, setCancelResult] = useState<CancelResult | null>(null);

  // Detect ?updateCard=<token> on mount (client-only so static prerender needs no Suspense)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const token = params.get('updateCard');
    if (!token) return;

    setCardUpdateToken(token);
    setCardUpdateLoading(true);
    setCardUpdateError(null);

    fetch('/api/my-bookings/update-card/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    })
      .then(async (res) => ({ ok: res.ok, data: await res.json() }))
      .then(({ ok, data }) => {
        if (!ok || !data.success) {
          setCardUpdateError(data.message || 'This card update link is invalid or expired.');
          return;
        }
        if (data.alreadyAuthorized) {
          setCardUpdateSuccess(data.message);
          return;
        }
        setCardUpdateClientSecret(data.clientSecret);
        setCardUpdatePublishableKey(data.publishableKey);
        setCardUpdateBooking(data.booking);
      })
      .catch(() => {
        setCardUpdateError('Could not load card update session. Please try again or email info@caphillhall.ca.');
      })
      .finally(() => setCardUpdateLoading(false));
  }, []);

  const searchBookings = async () => {
    const trimmed = email.trim();
    if (!trimmed) {
      setMessage({ type: 'error', text: 'Please enter your email address' });
      return;
    }

    setLoading(true);
    setHasSearched(true);
    try {
      const response = await fetch(`/api/my-bookings?email=${encodeURIComponent(trimmed)}`);
      const data = await response.json();

      if (data.success) {
        setBookings(data.bookings);
        setMessage({
          type: 'info',
          text: `Found ${data.bookings.length} booking${data.bookings.length === 1 ? '' : 's'}`,
        });
      } else {
        setMessage({ type: 'error', text: data.message || 'Failed to fetch bookings' });
        setBookings([]);
      }
    } catch {
      setMessage({ type: 'error', text: 'Failed to fetch bookings' });
      setBookings([]);
    } finally {
      setLoading(false);
    }
  };

  const handleResendConfirmation = async (booking: Booking) => {
    setResendingRef(booking.booking_ref);
    try {
      const response = await fetch('/api/my-bookings/resend-confirmation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookingRef: booking.booking_ref,
          email: booking.customer_email,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        setMessage({ type: 'error', text: data.message || 'Could not resend confirmation email.' });
      } else {
        setMessage({ type: 'success', text: data.message });
      }
    } catch {
      setMessage({ type: 'error', text: 'Network error resending confirmation email.' });
    } finally {
      setResendingRef(null);
    }
  };

  const handleOpenModifyDialog = (booking: Booking) => {
    setSelectedBooking(booking);
    setModifyStep('select');
    setModDate(booking.selected_date);
    setModType(booking.booking_type === 'fullday' ? 'fullday' : 'hourly');
    setModStartTime((booking.start_time || '12:00').slice(0, 5));
    setModDuration(Math.min(7, Math.max(1, booking.duration || 2)));
    setModQuote(null);
    setModAvailable(null);
    setModError(null);
    setModToken('');
    setModCode('');
    setModPaymentClientSecret(null);
    setModPublishableKey(null);
    setModResult(null);
    setModifyDialogOpen(true);
  };

  const handleCloseModifyDialog = () => {
    if (modSubmitting) return;
    setModifyDialogOpen(false);
  };

  const handleCheckModifyQuote = async () => {
    if (!selectedBooking) return;
    setModQuoteLoading(true);
    setModError(null);
    setModQuote(null);
    setModAvailable(null);
    try {
      const response = await fetch('/api/my-bookings/modify/quote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookingRef: selectedBooking.booking_ref,
          email: selectedBooking.customer_email,
          newDate: modDate,
          newBookingType: modType,
          newStartTime: modType === 'hourly' ? modStartTime : undefined,
          newDuration: modType === 'fullday' ? 14 : modDuration,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        setModError(data.message || 'Selected time slot is not valid.');
        return;
      }
      setModQuote(data.quote);
      setModAvailable(Boolean(data.available));
      if (!data.available) {
        setModError('That date and time is already booked. Please try another slot.');
      }
    } catch {
      setModError('Network error checking availability. Please try again.');
    } finally {
      setModQuoteLoading(false);
    }
  };

  const handleRequestModifyCode = async () => {
    if (!selectedBooking) return;
    setModSubmitting(true);
    setModError(null);
    try {
      const response = await fetch('/api/my-bookings/modify/request-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookingRef: selectedBooking.booking_ref,
          email: selectedBooking.customer_email,
          newDate: modDate,
          newBookingType: modType,
          newStartTime: modType === 'hourly' ? modStartTime : undefined,
          newDuration: modType === 'fullday' ? 14 : modDuration,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        setModError(data.message || 'Could not send verification code.');
        return;
      }
      setModToken(data.token);
      setModQuote(data.quote);
      setModPaymentClientSecret(data.paymentClientSecret ?? null);
      setModPublishableKey(data.publishableKey ?? null);
      setModCode('');
      setModifyStep('verify');
    } catch {
      setModError('Network error requesting verification code.');
    } finally {
      setModSubmitting(false);
    }
  };

  const handleConfirmModification = async (paymentIntentId?: string) => {
    if (!selectedBooking || !modToken) return;
    const cleanedCode = modCode.trim();
    if (!/^\d{6}$/.test(cleanedCode)) {
      setModError('Please enter the 6-digit verification code from your email.');
      setModSubmitting(false);
      return;
    }
    setModSubmitting(true);
    setModError(null);
    try {
      const response = await fetch('/api/my-bookings/modify/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: modToken,
          code: cleanedCode,
          paymentIntentId,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        setModError(data.message || 'Could not complete modification.');
        return;
      }
      setModResult(data);
      setModifyStep('done');
      if (data.booking) {
        setBookings((prev) => prev.map((b) => (b.id === selectedBooking.id ? { ...b, ...data.booking } : b)));
      }
      setMessage({ type: 'success', text: data.message });
    } catch {
      setModError('Network error confirming modification. Please check your email before retrying.');
    } finally {
      setModSubmitting(false);
    }
  };

  const handleOpenCancelDialog = (booking: Booking) => {
    setSelectedBooking(booking);
    setCancelStep('review');
    setCancelReason('');
    setCancelToken('');
    setVerificationCode('');
    setServerPolicy(null);
    setCancelError(null);
    setCancelResult(null);
    setCancelDialogOpen(true);
  };

  const handleCloseCancelDialog = () => {
    if (cancelSubmitting) return;
    setCancelDialogOpen(false);
  };

  const handleRequestVerificationCode = async () => {
    if (!selectedBooking) return;
    setCancelSubmitting(true);
    setCancelError(null);
    try {
      const response = await fetch('/api/my-bookings/cancel/request-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookingRef: selectedBooking.booking_ref,
          email: selectedBooking.customer_email,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        setCancelError(data.message || 'Could not send verification code. Please try again.');
        return;
      }
      setCancelToken(data.token);
      setServerPolicy(data.policy);
      setVerificationCode('');
      setCancelStep('verify');
    } catch {
      setCancelError('Network error sending verification code. Please try again.');
    } finally {
      setCancelSubmitting(false);
    }
  };

  const handleConfirmCancellation = async () => {
    if (!selectedBooking || !cancelToken) return;
    const cleanedCode = verificationCode.trim();
    if (!/^\d{6}$/.test(cleanedCode)) {
      setCancelError('Please enter the 6-digit verification code from your email.');
      return;
    }
    setCancelSubmitting(true);
    setCancelError(null);
    try {
      const response = await fetch('/api/my-bookings/cancel/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: cancelToken,
          code: cleanedCode,
          cancellationReason: cancelReason.trim() || undefined,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        setCancelError(data.message || 'Could not complete cancellation.');
        return;
      }
      setCancelResult(data);
      setCancelStep('done');
      setBookings((prev) =>
        prev.map((b) =>
          b.id === selectedBooking.id
            ? {
                ...b,
                status: 'cancelled',
                cancelled_at: new Date().toISOString(),
                refund_amount: data.refundAmount ?? b.refund_amount,
                damage_deposit_authorization_status: data.damageDepositReleased
                  ? 'released'
                  : b.damage_deposit_authorization_status,
              }
            : b
        )
      );
      setMessage({ type: 'success', text: data.message });
    } catch {
      setCancelError('Network error confirming cancellation. Please check your email before retrying.');
    } finally {
      setCancelSubmitting(false);
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'confirmed':
        return 'success';
      case 'cancelled':
        return 'error';
      case 'pending':
        return 'warning';
      default:
        return 'default';
    }
  };

  const formatDepositStatus = (booking: Booking): string | null => {
    const amount = Number(booking.damage_deposit_amount ?? 0);
    if (!amount || booking.comped) return null;
    switch (booking.damage_deposit_authorization_status) {
      case 'authorized':
        return `$${amount.toFixed(2)} CAD temporary hold authorized`;
      case 'pending':
        return `$${amount.toFixed(2)} CAD hold placed 2 days before event`;
      case 'released':
        return `$${amount.toFixed(2)} CAD hold released`;
      case 'captured':
        return `$${amount.toFixed(2)} CAD deposit charged`;
      default:
        return null;
    }
  };

  const previewQuote: SelfServiceRefundQuote | null = selectedBooking
    ? calculateSelfServiceRefund({
        selectedDate: selectedBooking.selected_date,
        startTime: selectedBooking.start_time,
        calculatedPrice: selectedBooking.calculated_price,
        comped: selectedBooking.comped,
        paymentStatus: selectedBooking.payment_status,
      })
    : null;

  const activePolicy = serverPolicy ?? previewQuote;

  return (
    <Container maxWidth="lg" sx={{ mt: 4, mb: 4 }}>
      <Typography variant="h4" component="h1" gutterBottom>
        My Bookings
      </Typography>

      <Typography variant="body1" paragraph sx={{ mb: 4 }}>
        Enter your email address to view, reschedule, resend confirmation, or cancel your bookings at Capitol Hill Hall.
      </Typography>

      {/* 24-Hour Damage Deposit Card Update Panel (?updateCard=<token>) */}
      {cardUpdateToken && (
        <Card sx={{ mb: 4, border: '2px solid', borderColor: cardUpdateSuccess ? 'success.main' : 'warning.main' }}>
          <CardContent>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5 }}>
              <CreditCardIcon color={cardUpdateSuccess ? 'success' : 'warning'} />
              <Typography variant="h6">
                Update Payment Card for Damage Deposit Hold
              </Typography>
            </Box>

            {cardUpdateLoading && (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, py: 2 }}>
                <CircularProgress size={22} />
                <Typography variant="body2">Loading your booking details...</Typography>
              </Box>
            )}

            {cardUpdateError && (
              <Alert severity="error" sx={{ mb: 1 }}>
                {cardUpdateError}
              </Alert>
            )}

            {cardUpdateSuccess && (
              <Alert severity="success" icon={<CheckCircleIcon />}>
                {cardUpdateSuccess}
              </Alert>
            )}

            {!cardUpdateLoading && !cardUpdateSuccess && cardUpdateBooking && cardUpdateClientSecret && cardUpdateStripePromise && (
              <Box>
                <Typography variant="body2" sx={{ mb: 1 }}>
                  <strong>Booking:</strong> {cardUpdateBooking.bookingRef} — {formatCalendarDate(cardUpdateBooking.selectedDate)} (
                  {formatBookingTime(cardUpdateBooking.startTime)} – {formatBookingTime(cardUpdateBooking.endTime)} PT)
                </Typography>
                <Alert severity="info" sx={{ mb: 2 }}>
                  Enter a replacement card below to place the temporary{' '}
                  <strong>${cardUpdateBooking.damageDepositAmount.toFixed(2)} CAD</strong> refundable damage deposit hold and keep your booking confirmed.
                </Alert>
                <Elements stripe={cardUpdateStripePromise}>
                  <CardUpdateStripeForm
                    token={cardUpdateToken}
                    clientSecret={cardUpdateClientSecret}
                    depositAmount={cardUpdateBooking.damageDepositAmount}
                    onSuccess={(msg) => setCardUpdateSuccess(msg)}
                  />
                </Elements>
              </Box>
            )}
          </CardContent>
        </Card>
      )}

      {message && (
        <Alert severity={message.type} sx={{ mb: 3 }} onClose={() => setMessage(null)}>
          {message.text}
        </Alert>
      )}

      {/* Search Section */}
      <Card sx={{ mb: 4 }}>
        <CardContent>
          <Box sx={{ display: 'flex', gap: 2, alignItems: 'center' }}>
            <TextField
              fullWidth
              label="Email Address"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Enter your email address"
              onKeyDown={(e) => e.key === 'Enter' && searchBookings()}
            />
            <Button
              variant="contained"
              startIcon={loading ? <CircularProgress size={20} /> : <SearchIcon />}
              onClick={searchBookings}
              disabled={loading}
              sx={{ minWidth: 120 }}
            >
              {loading ? 'Searching...' : 'Search'}
            </Button>
          </Box>
        </CardContent>
      </Card>

      {/* Bookings List */}
      {bookings.length > 0 && (
        <Box>
          <Typography variant="h6" gutterBottom>
            Your Bookings ({bookings.length})
          </Typography>

          <Grid container spacing={3}>
            {bookings.map((booking) => {
              const quote = calculateSelfServiceRefund({
                selectedDate: booking.selected_date,
                startTime: booking.start_time,
                calculatedPrice: booking.calculated_price,
                comped: booking.comped,
                paymentStatus: booking.payment_status,
              });
              const depositText = formatDepositStatus(booking);

              return (
                <Grid item xs={12} md={6} key={booking.id}>
                  <Card>
                    <CardContent>
                      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', mb: 2 }}>
                        <Typography variant="h6" component="h3">
                          {booking.booking_ref}
                        </Typography>
                        <Chip
                          label={booking.status}
                          color={getStatusColor(booking.status) as 'success' | 'error' | 'warning' | 'default'}
                          size="small"
                        />
                      </Box>

                      <Typography variant="body2" color="text.secondary" gutterBottom>
                        <strong>{booking.event_type}</strong>
                      </Typography>

                      <Typography variant="body2" gutterBottom>
                        📅 {formatCalendarDate(booking.selected_date)}
                      </Typography>

                      <Typography variant="body2" gutterBottom>
                        🕐 {formatBookingTime(booking.start_time)} - {formatBookingTime(booking.end_time)} PT
                      </Typography>

                      <Typography variant="body2" gutterBottom>
                        👥 {booking.guest_count} guests
                      </Typography>

                      <Typography variant="body2" gutterBottom>
                        💰 ${booking.calculated_price.toFixed(2)} CAD
                      </Typography>

                      {depositText && (
                        <Typography variant="body2" color="text.secondary" gutterBottom>
                          🛡️ Damage deposit: {depositText}
                        </Typography>
                      )}

                      {booking.status === 'cancelled' && booking.refund_amount != null && booking.refund_amount > 0 && (
                        <Typography variant="body2" color="success.main" gutterBottom>
                          💳 Refunded: ${booking.refund_amount.toFixed(2)} CAD
                        </Typography>
                      )}

                      <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
                        Booked on {formatCalendarDate(booking.created_at, 'short')}
                      </Typography>

                      {booking.status === 'confirmed' && (
                        <Box sx={{ mt: 2, display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                          {quote.eligible && (
                            <>
                              <Button
                                variant="outlined"
                                size="small"
                                startIcon={<EditIcon />}
                                onClick={() => handleOpenModifyDialog(booking)}
                              >
                                Reschedule / Modify
                              </Button>
                              <Button
                                variant="outlined"
                                color="error"
                                size="small"
                                startIcon={<CancelIcon />}
                                onClick={() => handleOpenCancelDialog(booking)}
                              >
                                Cancel
                              </Button>
                            </>
                          )}
                          <Button
                            variant="text"
                            size="small"
                            startIcon={
                              resendingRef === booking.booking_ref ? <CircularProgress size={14} /> : <EmailIcon />
                            }
                            disabled={resendingRef === booking.booking_ref}
                            onClick={() => handleResendConfirmation(booking)}
                          >
                            {resendingRef === booking.booking_ref ? 'Sending...' : 'Resend Confirmation'}
                          </Button>
                        </Box>
                      )}
                    </CardContent>
                  </Card>
                </Grid>
              );
            })}
          </Grid>
        </Box>
      )}

      {bookings.length === 0 && hasSearched && email && !loading && (
        <Card>
          <CardContent sx={{ textAlign: 'center', py: 4 }}>
            <EventIcon sx={{ fontSize: 64, color: 'text.secondary', mb: 2 }} />
            <Typography variant="h6" gutterBottom>
              No bookings found
            </Typography>
            <Typography variant="body2" color="text.secondary">
              No bookings found for {email}. Please check your email address or contact us at info@caphillhall.ca if you believe this is an error.
            </Typography>
          </CardContent>
        </Card>
      )}

      {/* Self-Service Modify / Reschedule Dialog */}
      <Dialog open={modifyDialogOpen} onClose={handleCloseModifyDialog} maxWidth="sm" fullWidth>
        <DialogTitle>
          {modifyStep === 'done'
            ? 'Booking Updated'
            : `Modify Booking ${selectedBooking?.booking_ref ?? ''}`}
        </DialogTitle>
        <DialogContent>
          {modError && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {modError}
            </Alert>
          )}

          {selectedBooking && modifyStep === 'select' && (
            <Box sx={{ mt: 1 }}>
              <Typography variant="body2" sx={{ mb: 1 }}>
                <strong>Current Slot:</strong> {formatCalendarDate(selectedBooking.selected_date)} (
                {formatBookingTime(selectedBooking.start_time)} – {formatBookingTime(selectedBooking.end_time)} PT)
              </Typography>
              <Typography variant="body2" sx={{ mb: 2 }}>
                <strong>Current Rental Paid:</strong> ${selectedBooking.calculated_price.toFixed(2)} CAD
              </Typography>

              <Divider sx={{ my: 2 }} />

              <Grid container spacing={2}>
                <Grid item xs={12} sm={6}>
                  <TextField
                    fullWidth
                    select
                    label="Booking Type"
                    value={modType}
                    onChange={(e) => {
                      setModType(e.target.value as 'hourly' | 'fullday');
                      setModQuote(null);
                      setModAvailable(null);
                      setModError(null);
                    }}
                  >
                    <MenuItem value="hourly">Hourly ($50/hr)</MenuItem>
                    <MenuItem value="fullday">Full Day (8:00 AM – 10:00 PM)</MenuItem>
                  </TextField>
                </Grid>

                <Grid item xs={12} sm={6}>
                  <TextField
                    fullWidth
                    type="date"
                    label="New Date"
                    value={modDate}
                    InputLabelProps={{ shrink: true }}
                    onChange={(e) => {
                      setModDate(e.target.value);
                      setModQuote(null);
                      setModAvailable(null);
                      setModError(null);
                    }}
                  />
                </Grid>

                {modType === 'hourly' && (
                  <>
                    <Grid item xs={12} sm={6}>
                      <TextField
                        fullWidth
                        select
                        label="New Start Time (PT)"
                        value={modStartTime}
                        onChange={(e) => {
                          setModStartTime(e.target.value);
                          setModQuote(null);
                          setModAvailable(null);
                          setModError(null);
                        }}
                      >
                        {START_TIME_OPTIONS.map((opt) => (
                          <MenuItem key={opt.value} value={opt.value}>
                            {opt.label}
                          </MenuItem>
                        ))}
                      </TextField>
                    </Grid>
                    <Grid item xs={12} sm={6}>
                      <TextField
                        fullWidth
                        select
                        label="Duration"
                        value={modDuration}
                        onChange={(e) => {
                          setModDuration(Number(e.target.value));
                          setModQuote(null);
                          setModAvailable(null);
                          setModError(null);
                        }}
                      >
                        {[1, 2, 3, 4, 5, 6, 7].map((hrs) => (
                          <MenuItem key={hrs} value={hrs}>
                            {hrs} hour{hrs === 1 ? '' : 's'}
                          </MenuItem>
                        ))}
                      </TextField>
                    </Grid>
                  </>
                )}
              </Grid>

              <Box sx={{ mt: 2 }}>
                <Button
                  variant="outlined"
                  onClick={handleCheckModifyQuote}
                  disabled={modQuoteLoading || !modDate}
                  startIcon={modQuoteLoading ? <CircularProgress size={16} /> : undefined}
                >
                  {modQuoteLoading ? 'Checking Availability...' : 'Check Availability & Price'}
                </Button>
              </Box>

              {modQuote && modAvailable && (
                <Alert
                  severity={
                    modQuote.chargeAmount > 0
                      ? 'info'
                      : modQuote.refundFrozen
                        ? 'warning'
                        : 'success'
                  }
                  sx={{ mt: 2 }}
                >
                  <Typography variant="body2" fontWeight="bold" gutterBottom>
                    Available: {formatCalendarDate(modDate)} ({formatBookingTime(modQuote.newStartTime)} –{' '}
                    {formatBookingTime(modQuote.newEndTime)} PT)
                  </Typography>
                  <Typography variant="body2">{modQuote.summary}</Typography>
                  {modQuote.refundAmount > 0 && (
                    <Typography variant="caption" display="block" sx={{ mt: 0.5 }}>
                      {modQuote.refundRail === 'etransfer'
                        ? 'Refund will be sent via Interac e-Transfer within 2–3 business days.'
                        : 'Refund will be issued automatically back to your original payment card.'}
                    </Typography>
                  )}
                </Alert>
              )}

              <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 2 }}>
                All events must end by 10:00 PM PT. Upgrading charges the difference via card; price-reduction refunds are available 21+ days before your original event date.
              </Typography>
            </Box>
          )}

          {selectedBooking && modifyStep === 'verify' && modQuote && (
            <Box>
              <Alert severity="info" sx={{ mb: 2 }}>
                We sent a 6-digit verification code to <strong>{selectedBooking.customer_email}</strong>.
                Enter it below within 15 minutes to confirm your new slot.
              </Alert>

              <Typography variant="body2" sx={{ mb: 1 }}>
                <strong>New Slot:</strong> {formatCalendarDate(modDate)} ({formatBookingTime(modQuote.newStartTime)} –{' '}
                {formatBookingTime(modQuote.newEndTime)} PT)
              </Typography>
              <Typography variant="body2" sx={{ mb: 2 }}>
                {modQuote.summary}
              </Typography>

              <TextField
                fullWidth
                label="6-Digit Verification Code"
                value={modCode}
                onChange={(e) => setModCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="123456"
                inputProps={{ inputMode: 'numeric', maxLength: 6 }}
                autoFocus
                sx={{ mb: 1 }}
              />

              <Button size="small" onClick={handleRequestModifyCode} disabled={modSubmitting}>
                Resend code
              </Button>

              {modQuote.chargeAmount > 0 && modPaymentClientSecret && modStripePromise && (
                <Elements stripe={modStripePromise}>
                  <ModifyUpgradeCardForm
                    clientSecret={modPaymentClientSecret}
                    chargeAmount={modQuote.chargeAmount}
                    code={modCode}
                    submitting={modSubmitting}
                    onStartSubmit={() => {
                      setModSubmitting(true);
                      setModError(null);
                    }}
                    onPaymentError={(msg) => {
                      setModError(msg);
                      setModSubmitting(false);
                    }}
                    onPaymentSucceeded={(piId) => handleConfirmModification(piId)}
                  />
                </Elements>
              )}
            </Box>
          )}

          {modifyStep === 'done' && modResult && (
            <Box sx={{ textAlign: 'center', py: 1 }}>
              <CheckCircleIcon color="success" sx={{ fontSize: 56, mb: 1 }} />
              <Typography variant="body1" gutterBottom>
                {modResult.message}
              </Typography>
              {modResult.chargedAmount > 0 && (
                <Typography variant="body2" sx={{ mt: 1 }}>
                  Additional charge paid: <strong>${modResult.chargedAmount.toFixed(2)} CAD</strong>
                </Typography>
              )}
              {modResult.refundedAmount > 0 && (
                <Typography variant="body2" color="success.main" sx={{ mt: 1 }}>
                  Refund issued to your card: <strong>${modResult.refundedAmount.toFixed(2)} CAD</strong>
                </Typography>
              )}
              {modResult.pendingETransferAmount > 0 && (
                <Typography variant="body2" color="info.main" sx={{ mt: 1 }}>
                  Interac e-Transfer refund of <strong>${modResult.pendingETransferAmount.toFixed(2)} CAD</strong> will be sent within 2–3 business days.
                </Typography>
              )}
              <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
                An updated confirmation email has been sent to {selectedBooking?.customer_email}, and your door access code will be updated automatically for the new time.
              </Typography>
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          {modifyStep === 'select' && (
            <>
              <Button onClick={handleCloseModifyDialog} disabled={modSubmitting}>
                Cancel
              </Button>
              <Button
                variant="contained"
                onClick={handleRequestModifyCode}
                disabled={modSubmitting || !modQuote || !modAvailable}
              >
                {modSubmitting ? 'Sending Code...' : 'Email Verification Code'}
              </Button>
            </>
          )}

          {modifyStep === 'verify' && (
            <>
              <Button onClick={() => setModifyStep('select')} disabled={modSubmitting}>
                Back
              </Button>
              {(!modQuote || modQuote.chargeAmount <= 0) && (
                <Button
                  variant="contained"
                  onClick={() => handleConfirmModification()}
                  disabled={modSubmitting || modCode.trim().length !== 6}
                >
                  {modSubmitting ? 'Updating...' : 'Confirm Change'}
                </Button>
              )}
            </>
          )}

          {modifyStep === 'done' && (
            <Button variant="contained" onClick={handleCloseModifyDialog}>
              Done
            </Button>
          )}
        </DialogActions>
      </Dialog>

      {/* Self-Service Cancel Booking Dialog */}
      <Dialog open={cancelDialogOpen} onClose={handleCloseCancelDialog} maxWidth="sm" fullWidth>
        <DialogTitle>
          {cancelStep === 'done' ? 'Booking Cancelled' : `Cancel Booking ${selectedBooking?.booking_ref ?? ''}`}
        </DialogTitle>
        <DialogContent>
          {cancelError && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {cancelError}
            </Alert>
          )}

          {selectedBooking && cancelStep === 'review' && activePolicy && (
            <Box>
              <Typography variant="body2" sx={{ mb: 1 }}>
                <strong>Event:</strong> {selectedBooking.event_type} on {formatCalendarDate(selectedBooking.selected_date)} (
                {formatBookingTime(selectedBooking.start_time)} – {formatBookingTime(selectedBooking.end_time)} PT)
              </Typography>
              <Typography variant="body2" sx={{ mb: 2 }}>
                <strong>Rental Paid:</strong> ${selectedBooking.calculated_price.toFixed(2)} CAD
              </Typography>

              <Divider sx={{ my: 2 }} />

              <Alert severity={activePolicy.fullRefund ? 'info' : 'warning'} sx={{ mb: 2 }}>
                <Typography variant="body2" fontWeight="bold" gutterBottom>
                  {activePolicy.policySummary}
                </Typography>
                <Typography variant="body2">
                  Estimated refund: <strong>${activePolicy.refundAmount.toFixed(2)} CAD</strong>
                  {activePolicy.cancellationFee > 0 && (
                    <> (after ${activePolicy.cancellationFee.toFixed(2)} CAD cancellation fee)</>
                  )}
                </Typography>
                <Typography variant="caption" display="block" sx={{ mt: 0.5 }}>
                  Any damage deposit hold on your card will be released automatically, and your booking slot will be freed immediately.
                </Typography>
              </Alert>

              <TextField
                fullWidth
                label="Reason for cancelling (optional)"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                multiline
                rows={2}
                inputProps={{ maxLength: 500 }}
                sx={{ mb: 2 }}
              />

              <Typography variant="caption" color="text.secondary" display="block">
                To verify your request, we will email a 6-digit code to <strong>{selectedBooking.customer_email}</strong>.
                If you are cancelling due to a hall issue or special circumstances, please email{' '}
                <a href={`mailto:info@caphillhall.ca?subject=Cancellation Inquiry ${selectedBooking.booking_ref}`}>
                  info@caphillhall.ca
                </a>{' '}
                before cancelling.
              </Typography>
            </Box>
          )}

          {selectedBooking && cancelStep === 'verify' && (
            <Box>
              <Alert severity="info" sx={{ mb: 2 }}>
                We sent a 6-digit verification code to <strong>{selectedBooking.customer_email}</strong>.
                Enter it below within 15 minutes to permanently cancel your booking.
              </Alert>

              {serverPolicy && (
                <Typography variant="body2" sx={{ mb: 2 }}>
                  Refund to be processed: <strong>${serverPolicy.refundAmount.toFixed(2)} CAD</strong>
                  {serverPolicy.refundRail === 'etransfer' && ' (via Interac e-Transfer within 2–3 business days)'}
                  {serverPolicy.refundRail === 'stripe' && ' (back to your original card)'}
                </Typography>
              )}

              <TextField
                fullWidth
                label="6-Digit Verification Code"
                value={verificationCode}
                onChange={(e) => setVerificationCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="123456"
                inputProps={{ inputMode: 'numeric', maxLength: 6 }}
                autoFocus
                sx={{ mb: 1 }}
              />

              <Button
                size="small"
                onClick={handleRequestVerificationCode}
                disabled={cancelSubmitting}
              >
                Resend code
              </Button>
            </Box>
          )}

          {cancelStep === 'done' && cancelResult && (
            <Box sx={{ textAlign: 'center', py: 1 }}>
              <CheckCircleIcon color="success" sx={{ fontSize: 56, mb: 1 }} />
              <Typography variant="body1" gutterBottom>
                {cancelResult.message}
              </Typography>
              {cancelResult.damageDepositReleased && (
                <Typography variant="body2" color="success.main" sx={{ mt: 1 }}>
                  Your damage deposit hold has been released.
                </Typography>
              )}
              <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
                A written confirmation email has been sent to {selectedBooking?.customer_email}.
              </Typography>
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          {cancelStep === 'review' && (
            <>
              <Button onClick={handleCloseCancelDialog} disabled={cancelSubmitting}>
                Keep Booking
              </Button>
              <Button
                variant="contained"
                color="error"
                onClick={handleRequestVerificationCode}
                disabled={cancelSubmitting || !activePolicy?.eligible}
              >
                {cancelSubmitting ? 'Sending Code...' : 'Email Verification Code'}
              </Button>
            </>
          )}

          {cancelStep === 'verify' && (
            <>
              <Button onClick={() => setCancelStep('review')} disabled={cancelSubmitting}>
                Back
              </Button>
              <Button
                variant="contained"
                color="error"
                onClick={handleConfirmCancellation}
                disabled={cancelSubmitting || verificationCode.trim().length !== 6}
              >
                {cancelSubmitting ? 'Cancelling...' : 'Confirm Cancellation'}
              </Button>
            </>
          )}

          {cancelStep === 'done' && (
            <Button variant="contained" onClick={handleCloseCancelDialog}>
              Done
            </Button>
          )}
        </DialogActions>
      </Dialog>
    </Container>
  );
}
