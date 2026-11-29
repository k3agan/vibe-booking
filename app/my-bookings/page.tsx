'use client';

import React, { useState } from 'react';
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
} from '@mui/material';
import {
  Search as SearchIcon,
  Edit as EditIcon,
  Cancel as CancelIcon,
  Event as EventIcon,
  CheckCircle as CheckCircleIcon,
} from '@mui/icons-material';
import { formatBookingTime, formatCalendarDate } from '@/lib/date-display';
import { calculateSelfServiceRefund, SelfServiceRefundQuote } from '@/lib/cancellation-policy';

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

type CancelStep = 'review' | 'verify' | 'done';

export default function MyBookingsPage() {
  const [email, setEmail] = useState('');
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [selectedBooking, setSelectedBooking] = useState<Booking | null>(null);
  const [modifyDialogOpen, setModifyDialogOpen] = useState(false);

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

  const handleModifyBooking = (booking: Booking) => {
    setSelectedBooking(booking);
    setModifyDialogOpen(true);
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
        Enter your email address to view, manage, or cancel your bookings at Capitol Hill Hall.
      </Typography>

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

                      {booking.status === 'cancelled' && booking.refund_amount != null && booking.refund_amount > 0 && (
                        <Typography variant="body2" color="success.main" gutterBottom>
                          💳 Refunded: ${booking.refund_amount.toFixed(2)} CAD
                        </Typography>
                      )}

                      <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
                        Booked on {formatCalendarDate(booking.created_at, 'short')}
                      </Typography>

                      {booking.status === 'confirmed' && quote.eligible && (
                        <Box sx={{ mt: 2, display: 'flex', gap: 1 }}>
                          <Button
                            variant="outlined"
                            size="small"
                            startIcon={<EditIcon />}
                            onClick={() => handleModifyBooking(booking)}
                          >
                            Modify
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

      {/* Modify Booking Dialog */}
      <Dialog open={modifyDialogOpen} onClose={() => setModifyDialogOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Modify Booking</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            Booking modifications are subject to availability and may incur additional charges.
            Please contact us at info@caphillhall.ca for assistance.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setModifyDialogOpen(false)}>Close</Button>
          <Button
            variant="contained"
            href={`mailto:info@caphillhall.ca?subject=Modify Booking ${selectedBooking?.booking_ref}`}
          >
            Contact Us
          </Button>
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
