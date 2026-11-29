'use client';

import React, { useState, useEffect } from 'react';
import { loadStripe } from '@stripe/stripe-js';
import { formatLocalDateOnly } from '@/lib/date-display';
import { isValidEmailAddress } from '@/lib/email-validation';
import {
  Elements,
  CardElement,
  useStripe,
  useElements
} from '@stripe/react-stripe-js';
import { 
  Container, 
  Typography, 
  Box, 
  Paper, 
  TextField, 
  Button, 
  Grid, 
  FormControl, 
  InputLabel, 
  Select, 
  MenuItem, 
  FormControlLabel, 
  RadioGroup, 
  Radio,
  Divider,
  Card,
  CardContent,
  Alert,
  Checkbox
} from '@mui/material';
import { DatePicker } from '@mui/x-date-pickers/DatePicker';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns';
import RentalAgreement from '../components/RentalAgreement';
import { useStripeConfig } from '../hooks/useStripeConfig';
import { trackPurchase, trackBeginCheckout } from '../../lib/gtm-events';
import { calculateDaysUntilEvent } from '../../lib/enhanced-conversions';
import {
  calculateBookingPriceWithSurcharges,
  getBookingRateInfo,
  getBookingWindowTimeStrings,
  NEW_BOOKING_LATEST_END_MINUTES,
  validateNewBookingTimes
} from '../../lib/booking';
import { formatDepositAmount } from '../../lib/deposit-tiers';

const FRIEND_CODE_REGEX = /(friend|discount)\s*code\s*[:#]\s*[a-z0-9_-]+/i;

type DamageDepositQuoteStatus = 'idle' | 'loading' | 'ready' | 'error';

// Payment Form Component
function PaymentForm({ formData, calculatedPrice, onPaymentSuccess, damageDepositAmount, damageDepositStatus, onRetryDamageDeposit }: {
  formData: any;
  calculatedPrice: number;
  onPaymentSuccess: (bookingRef: string) => void;
  damageDepositAmount: number | null;
  damageDepositStatus: DamageDepositQuoteStatus;
  onRetryDamageDeposit: () => void;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const [isProcessing, setIsProcessing] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  // The renter must see the exact deposit hold amount before paying.
  const depositReady = damageDepositStatus === 'ready' && damageDepositAmount !== null;

  const handlePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    
    if (!stripe || !elements) {
      setPaymentError('Stripe not loaded. Please refresh the page.');
      return;
    }

    if (!depositReady) {
      setPaymentError('Please wait while we calculate your damage deposit hold.');
      return;
    }

    setIsProcessing(true);
    setPaymentError(null);

    try {
      console.log('Creating payment intent for amount:', calculatedPrice);
      
      const serializedBookingData = {
        ...formData,
        selectedDate: formData.selectedDate instanceof Date
          ? formatLocalDateOnly(formData.selectedDate)
          : formData.selectedDate,
      };

      // Create payment intent
      const response = await fetch('/api/create-payment-intent', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: calculatedPrice,
          bookingData: serializedBookingData,
        }),
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Failed to create payment intent');
      }

      const { clientSecret } = await response.json();
      console.log('Payment intent created, client secret received');

      // Confirm payment
      const { error, paymentIntent } = await stripe.confirmCardPayment(clientSecret, {
        payment_method: {
          card: elements.getElement(CardElement)!,
        },
      });

      if (error) {
        console.error('Payment error:', error);
        setPaymentError(error.message || 'Payment failed');
      } else if (paymentIntent.status === 'succeeded') {
        console.log('Payment successful:', paymentIntent.id);
        
        // Payment successful
        const successResponse = await fetch('/api/payment-success', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            paymentIntentId: paymentIntent.id,
            bookingData: serializedBookingData,
            quotedDamageDepositAmount: damageDepositAmount,
          }),
        });

        if (!successResponse.ok) {
          throw new Error('Failed to process booking confirmation');
        }

        const { bookingRef } = await successResponse.json();
        onPaymentSuccess(bookingRef);
      }
    } catch (error) {
      console.error('Payment process error:', error);
      setPaymentError(error instanceof Error ? error.message : 'An unexpected error occurred');
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <Box sx={{ mt: 3 }}>
      <Typography variant="h6" gutterBottom>
        Payment Information
      </Typography>
      
      <Box component="form" onSubmit={handlePayment}>
        <Box sx={{ mb: 3, p: 2, border: '1px solid #e0e0e0', borderRadius: 1 }}>
          <CardElement
            options={{
              style: {
                base: {
                  fontSize: '16px',
                  color: '#424770',
                  '::placeholder': {
                    color: '#aab7c4',
                  },
                },
              },
            }}
          />
        </Box>

        {paymentError && (
          <Alert severity="error" sx={{ mb: 2 }}>
            {paymentError}
          </Alert>
        )}

        {depositReady ? (
          <Alert severity="warning" sx={{ mb: 2 }}>
            A damage deposit hold of <strong>{formatDepositAmount(damageDepositAmount!)}</strong> will be placed on your card up to 3 days before your event. If the hold is declined, your booking is cancelled and the rental fee is not refunded.
          </Alert>
        ) : damageDepositStatus === 'error' ? (
          <Alert
            severity="error"
            sx={{ mb: 2 }}
            action={<Button color="inherit" size="small" onClick={onRetryDamageDeposit}>Retry</Button>}
          >
            We couldn&apos;t calculate your damage deposit hold. Please retry before paying.
          </Alert>
        ) : (
          <Alert severity="info" sx={{ mb: 2 }}>
            Calculating your damage deposit hold...
          </Alert>
        )}

        <Button
          type="submit"
          variant="contained"
          size="large"
          fullWidth
          disabled={!stripe || isProcessing || !depositReady}
          sx={{ py: 2 }}
        >
          {isProcessing ? 'Processing Payment...' : `Pay $${calculatedPrice}`}
        </Button>
      </Box>
    </Box>
  );
}

export default function BookNowPage() {
  const { stripe, isLoading: isStripeLoading, error: stripeError } = useStripeConfig();
  
  const [formData, setFormData] = useState({
    // Contact Information
    name: '',
    email: '',
    phone: '',
    organization: '',
    
    // Event Details
    eventType: '',
    guestCount: '',
    specialRequirements: '',
    
    // Date/Time Selection
    selectedDate: null as Date | null,
    startTime: '',
    
    // Duration Selection
    bookingType: 'hourly' as 'hourly' | 'fullday',
    duration: 1, // hours for hourly booking
    earlyAccessOption: 'none' as 'none' | 'standard' | 'extra',
    lateAccessOption: 'none' as 'none' | 'standard' | 'after_midnight',
  });

  const [calculatedPrice, setCalculatedPrice] = useState(0);
  const [pricingBreakdown, setPricingBreakdown] = useState<ReturnType<typeof calculateBookingPriceWithSurcharges> | null>(null);
  const [showPaymentForm, setShowPaymentForm] = useState(false);
  const [bookingSuccess, setBookingSuccess] = useState(false);
  const [bookingRef, setBookingRef] = useState('');
  const [isCheckingAvailability, setIsCheckingAvailability] = useState(false);
  const [availabilityError, setAvailabilityError] = useState<string | null>(null);
  const [friendBookingError, setFriendBookingError] = useState<string | null>(null);
  const [isFriendBookingProcessing, setIsFriendBookingProcessing] = useState(false);
  const [showRentalAgreement, setShowRentalAgreement] = useState(false);
  const [agreementAccepted, setAgreementAccepted] = useState(false);
  const [damageDepositAmount, setDamageDepositAmount] = useState<number | null>(null);
  const [damageDepositStatus, setDamageDepositStatus] = useState<DamageDepositQuoteStatus>('idle');
  const [damageDepositRetry, setDamageDepositRetry] = useState(0);

  // Server-side damage deposit quote (tier depends on date/time and whether the
  // renter has booked before). Fetched once the renter reaches the agreement /
  // payment step, and refreshed if any input changes so the amount shown always
  // matches what /api/payment-success will store.
  const needsDamageDepositQuote = showRentalAgreement || showPaymentForm;
  useEffect(() => {
    if (
      !needsDamageDepositQuote ||
      !formData.selectedDate ||
      (formData.bookingType === 'hourly' && !formData.startTime)
    ) {
      // Never leave a stale amount on screen for inputs we haven't quoted.
      setDamageDepositStatus('idle');
      setDamageDepositAmount(null);
      return;
    }

    let cancelled = false;
    setDamageDepositStatus('loading');
    setDamageDepositAmount(null);

    const timer = setTimeout(async () => {
      try {
        const response = await fetch('/api/damage-deposit-quote', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // Same field values (and Date serialization) that /api/payment-success receives.
          body: JSON.stringify({
            bookingData: {
              selectedDate: formData.selectedDate ? formatLocalDateOnly(formData.selectedDate) : null,
              startTime: formData.startTime,
              bookingType: formData.bookingType,
              duration: formData.duration,
              earlyAccessOption: formData.earlyAccessOption,
              lateAccessOption: formData.lateAccessOption,
              email: formData.email,
              phone: formData.phone,
            },
          }),
        });
        const result = await response.json();
        if (cancelled) return;
        if (!response.ok || typeof result.damageDepositAmount !== 'number') {
          throw new Error(result.error || 'Failed to calculate damage deposit');
        }
        setDamageDepositAmount(result.damageDepositAmount);
        setDamageDepositStatus('ready');
      } catch (error) {
        if (cancelled) return;
        console.error('Damage deposit quote error:', error);
        setDamageDepositStatus('error');
      }
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    needsDamageDepositQuote,
    damageDepositRetry,
    formData.selectedDate,
    formData.startTime,
    formData.bookingType,
    formData.duration,
    formData.earlyAccessOption,
    formData.lateAccessOption,
    formData.email,
    formData.phone,
  ]);

  // Start times every 30 min from 5 AM; the last start leaves at least 1 hour before
  // the 10:00 PM cutoff for new bookings (NEW_BOOKING_LATEST_END_MINUTES).
  const generateTimeOptions = () => {
    const options = [];
    for (let hour = 5; hour <= 21; hour++) {
      for (let minute = 0; minute < 60; minute += 30) {
        if (hour * 60 + minute + 60 > NEW_BOOKING_LATEST_END_MINUTES) continue;
        const timeString = `${hour.toString().padStart(2, '0')}:${minute.toString().padStart(2, '0')}`;
        const displayTime = new Date(2000, 0, 1, hour, minute).toLocaleTimeString('en-US', {
          hour: 'numeric',
          minute: '2-digit',
          hour12: true
        });
        options.push({ value: timeString, label: displayTime });
      }
    }
    return options;
  };

  const timeOptions = generateTimeOptions();

  // Hourly durations that still end by the 10:00 PM cutoff for the chosen start time.
  const fitsBeforeCutoff = (hours: number) => {
    if (!formData.startTime) return true;
    const [h, m] = formData.startTime.split(':').map(Number);
    return h * 60 + m + hours * 60 <= NEW_BOOKING_LATEST_END_MINUTES;
  };

  // If a new start time makes the chosen duration run past 10 PM, shorten it.
  useEffect(() => {
    if (formData.bookingType !== 'hourly' || !formData.startTime) return;
    if (!fitsBeforeCutoff(formData.duration)) {
      const longest = [7, 6, 5, 4, 3, 2, 1].find(fitsBeforeCutoff) ?? 1;
      setFormData((prev) => ({ ...prev, duration: longest }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formData.startTime, formData.bookingType]);
  const formatTimeLabel = (timeString: string) => {
    const [hour, minute] = timeString.split(':').map(Number);
    return new Date(2000, 0, 1, hour, minute).toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      hour12: true
    });
  };

  // Update price when form data changes
  useEffect(() => {
    if (!formData.selectedDate) {
      setCalculatedPrice(0);
      setPricingBreakdown(null);
      return;
    }

    if (formData.bookingType === 'hourly' && !formData.startTime) {
      const { hourlyRate } = getBookingRateInfo(formData.selectedDate);
      const basePrice = Number((hourlyRate * formData.duration).toFixed(2));
      setCalculatedPrice(basePrice);
      setPricingBreakdown({
        basePrice,
        baseRate: hourlyRate,
        surchargeTotal: 0,
        totalPrice: basePrice,
        items: [],
      });
      return;
    }

    const breakdown = calculateBookingPriceWithSurcharges({
      selectedDate: formData.selectedDate,
      startTime: formData.startTime,
      bookingType: formData.bookingType,
      duration: formData.duration,
      earlyAccessOption: formData.earlyAccessOption,
      lateAccessOption: formData.lateAccessOption,
    });
    setCalculatedPrice(breakdown.totalPrice);
    setPricingBreakdown(breakdown);
  }, [
    formData.selectedDate,
    formData.bookingType,
    formData.duration,
    formData.startTime,
    formData.earlyAccessOption,
    formData.lateAccessOption,
  ]);

  const handleInputChange = (field: string, value: any) => {
    const newFormData = {
      ...formData,
      [field]: value
    };
    
    setFormData(newFormData);

    if (field === 'specialRequirements') {
      setFriendBookingError(null);
    }
    
    // Track begin_checkout when user starts filling the form
    if (['name', 'email', 'phone'].includes(field) && value && !(formData as Record<string, any>)[field]) {
      trackBeginCheckout('CAD', calculatedPrice);
    }
    
    // Pricing recalculated in useEffect
  };

  const checkAvailability = async () => {
    setIsCheckingAvailability(true);
    setAvailabilityError(null);

    try {
      const response = await fetch('/api/check-availability', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          selectedDate: formData.selectedDate ? formatLocalDateOnly(formData.selectedDate) : undefined,
          startTime: formData.startTime,
          duration: formData.duration,
          bookingType: formData.bookingType,
          earlyAccessOption: formData.earlyAccessOption,
          lateAccessOption: formData.lateAccessOption,
        }),
      });

      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.error || 'Failed to check availability');
      }

      if (!result.available) {
        setAvailabilityError(`This time slot is not available. Conflicting events: ${result.conflictingEvents.map((e: any) => e.summary).join(', ')}`);
        return false;
      }

      return true;
    } catch (error) {
      console.error('Availability check error:', error);
      setAvailabilityError('Failed to check availability. Please try again.');
      return false;
    } finally {
      setIsCheckingAvailability(false);
    }
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    // Validate required fields
    if (!formData.name || !formData.email || !formData.phone || !formData.eventType || 
        !formData.guestCount || !formData.selectedDate) {
      alert('Please fill in all required fields');
      return;
    }

    if (!isValidEmailAddress(formData.email)) {
      alert('Please enter a valid email address including the domain (e.g., name@example.com)');
      return;
    }
    
    // For hourly bookings, start time is required
    if (formData.bookingType === 'hourly' && !formData.startTime) {
      alert('Please select a start time for hourly bookings');
      return;
    }
    
    const timeValidation = validateNewBookingTimes({
      selectedDate: formData.selectedDate,
      startTime: formData.startTime,
      bookingType: formData.bookingType,
      duration: formData.duration,
      earlyAccessOption: formData.earlyAccessOption,
      lateAccessOption: formData.lateAccessOption,
    });

    if (!timeValidation.valid) {
      setAvailabilityError(timeValidation.error || 'Invalid booking time selected.');
      return;
    }

    // Check availability first
    const isAvailable = await checkAvailability();
    if (!isAvailable) {
      return; // Stop if not available
    }
    
    console.log('Form submitted, showing rental agreement');
    setShowRentalAgreement(true);
  };

  const handlePaymentSuccess = (ref: string) => {
    setBookingRef(ref);
    setBookingSuccess(true);
    
    // Track purchase conversion
    const daysUntilEvent = formData.selectedDate ? 
      calculateDaysUntilEvent(formatLocalDateOnly(formData.selectedDate)) : 0;
    
    trackPurchase(ref, calculatedPrice, 'CAD', {
      event_type: formData.eventType,
      booking_type: formData.bookingType,
      days_until_event: daysUntilEvent,
      guest_count: parseInt(formData.guestCount)
    });
  };

  const handleFriendBookingSuccess = (ref: string) => {
    setBookingRef(ref);
    setBookingSuccess(true);
  };

  const handleAgreementAccept = async () => {
    setAgreementAccepted(true);
    setShowRentalAgreement(false);

    if (FRIEND_CODE_REGEX.test(formData.specialRequirements || '')) {
      setIsFriendBookingProcessing(true);
      setFriendBookingError(null);
      try {
        const response = await fetch('/api/friend-booking', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            bookingData: {
              ...formData,
              selectedDate: formData.selectedDate ? formatLocalDateOnly(formData.selectedDate) : null,
            },
          }),
        });

        const result = await response.json();

        if (!response.ok) {
          setFriendBookingError(result.error || 'Friend booking failed. Please continue with payment.');
          setShowPaymentForm(true);
          return;
        }

        handleFriendBookingSuccess(result.bookingRef);
        return;
      } catch (error) {
        console.error('Friend booking error:', error);
        setFriendBookingError('Friend booking failed. Please continue with payment.');
        setShowPaymentForm(true);
        return;
      } finally {
        setIsFriendBookingProcessing(false);
      }
    }

    setShowPaymentForm(true);
    console.log('Agreement accepted, showing payment form');
  };

  const handleAgreementClose = () => {
    setShowRentalAgreement(false);
    setAgreementAccepted(false);
  };


  // Show success message
  if (bookingSuccess) {
    return (
      <Container maxWidth="lg" sx={{ mt: 4, mb: 4 }}>
        <Box textAlign="center">
          <Typography variant="h3" component="h1" gutterBottom color="success.main">
            ✅ Booking Confirmed!
          </Typography>
          <Typography variant="h6" gutterBottom>
            Booking Reference: {bookingRef}
          </Typography>
          <Typography variant="body1" paragraph>
            Thank you for your booking! A confirmation email has been sent to {formData.email}.
          </Typography>
          <Button 
            variant="contained" 
            href="/availability"
            sx={{ mr: 2 }}
          >
            View Calendar
          </Button>
          <Button 
            variant="outlined" 
            href="/"
          >
            Return Home
          </Button>
        </Box>
      </Container>
    );
  }

  // Show loading state while Stripe is initializing
  if (isStripeLoading) {
    return (
      <Container maxWidth="lg" sx={{ mt: 4, mb: 4 }}>
        <Typography variant="h3" component="h1" gutterBottom>
          Book the Hall
        </Typography>
        <Box sx={{ textAlign: 'center', py: 4 }}>
          <Typography variant="h6">Loading payment system...</Typography>
        </Box>
      </Container>
    );
  }

  // Show error state if Stripe failed to load
  if (stripeError) {
    return (
      <Container maxWidth="lg" sx={{ mt: 4, mb: 4 }}>
        <Typography variant="h3" component="h1" gutterBottom>
          Book the Hall
        </Typography>
        <Alert severity="error" sx={{ mb: 2 }}>
          Payment system error: {stripeError}
        </Alert>
        <Typography variant="body1">
          Please refresh the page or contact support if the issue persists.
        </Typography>
      </Container>
    );
  }

  return (
    <LocalizationProvider dateAdapter={AdapterDateFns}>
      <Elements stripe={stripe}>
        <Container maxWidth="lg" sx={{ mt: 4, mb: 4 }}>
        <Typography variant="h3" component="h1" gutterBottom>
          Book the Hall
        </Typography>
        
        <Typography variant="body1" paragraph sx={{ mb: 4 }}>
          Reserve your perfect space for your event. All bookings support local charities in our community.
        </Typography>

        {/* Availability Notice */}
        <Alert severity="warning" sx={{ mb: 4 }}>
          <Typography variant="body2" sx={{ fontWeight: 'bold', mb: 1 }}>
            ⚠️ Important: Check Availability First
          </Typography>
          <Typography variant="body2">
            Please consult the <strong>Availability Calendar</strong> before submitting your booking. 
            Bookings will not be processed if there is an existing booking for your selected date and time.
          </Typography>
          <Button 
            variant="outlined" 
            size="small" 
            href="/availability" 
            sx={{ mt: 1 }}
          >
            View Availability Calendar
          </Button>
        </Alert>

        <Grid container spacing={4}>
          {/* Booking Form */}
          <Grid item xs={12} md={8}>
            <Paper elevation={3} sx={{ p: 4 }}>
              <form onSubmit={handleFormSubmit}>
                {/* Contact Information */}
                <Typography variant="h5" gutterBottom sx={{ mb: 3 }}>
                  Contact Information
                </Typography>
                
                <Grid container spacing={3} sx={{ mb: 4 }}>
                  <Grid item xs={12} sm={6}>
                    <TextField
                      fullWidth
                      label="Full Name *"
                      value={formData.name}
                      onChange={(e) => handleInputChange('name', e.target.value)}
                      required
                    />
                  </Grid>
                  <Grid item xs={12} sm={6}>
                    <TextField
                      fullWidth
                      label="Email Address *"
                      type="email"
                      value={formData.email}
                      onChange={(e) => handleInputChange('email', e.target.value)}
                      error={formData.email.trim().length > 0 && !isValidEmailAddress(formData.email)}
                      helperText={
                        formData.email.trim().length > 0 && !isValidEmailAddress(formData.email)
                          ? 'Please enter a complete email address (e.g., name@example.com)'
                          : 'Confirmation and door access codes will be sent here'
                      }
                      required
                    />
                  </Grid>
                  <Grid item xs={12} sm={6}>
                    <TextField
                      fullWidth
                      label="Phone Number *"
                      value={formData.phone}
                      onChange={(e) => handleInputChange('phone', e.target.value)}
                      required
                    />
                  </Grid>
                  <Grid item xs={12} sm={6}>
                    <TextField
                      fullWidth
                      label="Organization (Optional)"
                      value={formData.organization}
                      onChange={(e) => handleInputChange('organization', e.target.value)}
                    />
                  </Grid>
                </Grid>

                <Divider sx={{ my: 3 }} />

                {/* Event Details */}
                <Typography variant="h5" gutterBottom sx={{ mb: 3 }}>
                  Event Details
                </Typography>
                
                <Grid container spacing={3} sx={{ mb: 4 }}>
                  <Grid item xs={12} sm={6}>
                    <FormControl fullWidth>
                      <InputLabel>Event Type *</InputLabel>
                      <Select
                        value={formData.eventType}
                        onChange={(e) => handleInputChange('eventType', e.target.value)}
                        required
                      >
                        <MenuItem value="anniversary">Anniversary Celebration</MenuItem>
                        <MenuItem value="art-craft">Art & Craft Workshop</MenuItem>
                        <MenuItem value="baby-shower">Baby Shower</MenuItem>
                        <MenuItem value="birthday">Birthday Party</MenuItem>
                        <MenuItem value="community">Community Meeting</MenuItem>
                        <MenuItem value="corporate">Corporate/Team Event</MenuItem>
                        <MenuItem value="cultural">Cultural Celebration</MenuItem>
                        <MenuItem value="dance">Dance Class/Workshop</MenuItem>
                        <MenuItem value="fitness">Fitness Class</MenuItem>
                        <MenuItem value="fundraiser">Fundraiser</MenuItem>
                        <MenuItem value="game-night">Game Night</MenuItem>
                        <MenuItem value="graduation">Graduation Party</MenuItem>
                        <MenuItem value="martial-arts">Martial Arts Training</MenuItem>
                        <MenuItem value="movie-night">Movie Night</MenuItem>
                        <MenuItem value="music">Music Lesson/Concert</MenuItem>
                        <MenuItem value="other">Other</MenuItem>
                        <MenuItem value="religious">Religious Service/Event</MenuItem>
                        <MenuItem value="retirement">Retirement Party</MenuItem>
                        <MenuItem value="wedding">Wedding Reception</MenuItem>
                        <MenuItem value="workshop">Educational Workshop</MenuItem>
                        <MenuItem value="yoga">Yoga Class</MenuItem>
                      </Select>
                    </FormControl>
                  </Grid>
                  <Grid item xs={12} sm={6}>
                    <TextField
                      fullWidth
                      label="Expected Guest Count *"
                      type="number"
                      value={formData.guestCount}
                      onChange={(e) => handleInputChange('guestCount', e.target.value)}
                      required
                    />
                  </Grid>
                  <Grid item xs={12}>
                    <TextField
                      fullWidth
                      label="Special Requirements or Notes"
                      multiline
                      rows={3}
                      value={formData.specialRequirements}
                      onChange={(e) => handleInputChange('specialRequirements', e.target.value)}
                    />
                  </Grid>
                </Grid>

                <Divider sx={{ my: 3 }} />

                {/* Date/Time Selection */}
                <Typography variant="h5" gutterBottom sx={{ mb: 3 }}>
                  Date & Time Selection
                </Typography>
                
                <Grid container spacing={3} sx={{ mb: 4 }}>
                  <Grid item xs={12} sm={6}>
                    <DatePicker
                      label="Select Date *"
                      value={formData.selectedDate}
                      onChange={(date) => handleInputChange('selectedDate', date)}
                      minDate={new Date()}
                    />
                  </Grid>
                  {formData.bookingType === 'hourly' && (
                    <Grid item xs={12} sm={6}>
                      <FormControl fullWidth>
                        <InputLabel>Start Time *</InputLabel>
                        <Select
                          value={formData.startTime}
                          onChange={(e) => handleInputChange('startTime', e.target.value)}
                          required
                        >
                          {timeOptions.map((option) => (
                            <MenuItem key={option.value} value={option.value}>
                              {option.label}
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                    </Grid>
                  )}
                </Grid>

                {formData.bookingType === 'fullday' && (
                  <Alert severity="info" sx={{ mb: 3 }}>
                    Full-day bookings run from 8:00 AM to 10:00 PM (early access available for a fee). Bookings must end by 10:00 PM.
                  </Alert>
                )}

                {formData.bookingType === 'fullday' && (
                  <Grid container spacing={3} sx={{ mb: 4 }}>
                    <Grid item xs={12} sm={6}>
                      <FormControl fullWidth>
                        <InputLabel>Early Access</InputLabel>
                        <Select
                          value={formData.earlyAccessOption}
                          onChange={(e) => handleInputChange('earlyAccessOption', e.target.value)}
                        >
                          <MenuItem value="none">No Early Access</MenuItem>
                          <MenuItem value="standard">Standard Early (6:00 AM - 8:00 AM)</MenuItem>
                          <MenuItem value="extra">Extra Early (5:00 AM - 6:00 AM)</MenuItem>
                        </Select>
                      </FormControl>
                    </Grid>
                  </Grid>
                )}

                <Divider sx={{ my: 3 }} />

                {/* Duration Selection */}
                <Typography variant="h5" gutterBottom sx={{ mb: 3 }}>
                  Booking Duration
                </Typography>
                
                <FormControl component="fieldset" sx={{ mb: 3 }}>
                  <RadioGroup
                    value={formData.bookingType}
                    onChange={(e) => handleInputChange('bookingType', e.target.value)}
                  >
                    <FormControlLabel 
                      value="hourly" 
                      control={<Radio />} 
                      label="Hourly Booking (1-7 hours)" 
                    />
                    <FormControlLabel 
                      value="fullday" 
                      control={<Radio />} 
                      label="Full Day (8+ hours)" 
                    />
                  </RadioGroup>
                </FormControl>

                {formData.bookingType === 'hourly' && (
                  <Grid container spacing={3} sx={{ mb: 4 }}>
                    <Grid item xs={12} sm={6}>
                      <FormControl fullWidth>
                        <InputLabel>Duration (Hours)</InputLabel>
                        <Select
                          value={formData.duration}
                          onChange={(e) => handleInputChange('duration', e.target.value)}
                        >
                          {[1, 2, 3, 4, 5, 6, 7].filter(fitsBeforeCutoff).map(hours => (
                            <MenuItem key={hours} value={hours}>
                              {hours} {hours === 1 ? 'Hour' : 'Hours'}
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                    </Grid>
                  </Grid>
                )}

                {/* Availability Error */}
                {availabilityError && (
                  <Alert severity="error" sx={{ mt: 2, mb: 2 }}>
                    {availabilityError}
                  </Alert>
                )}

                {/* Submit Button */}
                <Button
                  type="submit"
                  variant="contained"
                  size="large"
                  fullWidth
                  disabled={isCheckingAvailability}
                  sx={{ mt: 3, py: 2 }}
                >
                  {isCheckingAvailability ? 'Checking Availability...' : 'Review Rental Agreement'}
                </Button>
              </form>

              {isFriendBookingProcessing && (
                <Alert severity="info" sx={{ mt: 3 }}>
                  Processing friend booking...
                </Alert>
              )}

              {friendBookingError && (
                <Alert severity="warning" sx={{ mt: 3 }}>
                  {friendBookingError}
                </Alert>
              )}

              {/* Payment Form */}
              {showPaymentForm && (
                <Box sx={{ mt: 3, p: 2, border: '2px solid #1976d2', borderRadius: 2 }}>
                  <Typography variant="h6" gutterBottom>
                    Payment Information
                  </Typography>
                  <Alert severity="success" sx={{ mb: 2 }}>
                    ✓ Rental agreement accepted. Proceed with secure payment to confirm your booking.
                  </Alert>
                  <Typography variant="body2" sx={{ mb: 2 }}>
                    Payment System: {stripeError ? 'Error' : 'Ready'}
                  </Typography>
                  <Elements stripe={stripe}>
                    <PaymentForm
                      formData={formData}
                      calculatedPrice={calculatedPrice}
                      onPaymentSuccess={handlePaymentSuccess}
                      damageDepositAmount={damageDepositAmount}
                      damageDepositStatus={damageDepositStatus}
                      onRetryDamageDeposit={() => setDamageDepositRetry((n) => n + 1)}
                    />
                  </Elements>
                </Box>
              )}
            </Paper>
          </Grid>

          {/* Pricing Summary */}
          <Grid item xs={12} md={4}>
            <Card elevation={3} sx={{ position: 'sticky', top: 20 }}>
              <CardContent>
                <Typography variant="h6" gutterBottom>
                  Booking Summary
                </Typography>
                
                {formData.selectedDate && (
                  <Box sx={{ mb: 2 }}>
                    <Typography variant="body2" color="text.secondary">
                      Date: {formData.selectedDate?.toLocaleDateString()}
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      Type: {formData.bookingType === 'hourly' ? 'Hourly' : 'Full Day'}
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      Time: {(() => {
                        if (formData.bookingType === 'hourly' && !formData.startTime) {
                          return 'TBD';
                        }

                        const windowTimes = getBookingWindowTimeStrings({
                          selectedDate: formData.selectedDate,
                          startTime: formData.startTime,
                          bookingType: formData.bookingType,
                          duration: formData.duration,
                          earlyAccessOption: formData.earlyAccessOption,
                          lateAccessOption: formData.lateAccessOption,
                        });
                        const endSuffix = windowTimes.endDayOffset > 0 ? ' (next day)' : '';
                        return `${formatTimeLabel(windowTimes.startTime)} - ${formatTimeLabel(windowTimes.endTime)}${endSuffix}`;
                      })()}
                    </Typography>
                    {formData.bookingType === 'hourly' && (
                      <Typography variant="body2" color="text.secondary">
                        Duration: {formData.duration} {formData.duration === 1 ? 'Hour' : 'Hours'}
                      </Typography>
                    )}
                    {(() => {
                      const { label } = getBookingRateInfo(formData.selectedDate);
                      return (
                        <Typography variant="body2" color="primary.main" sx={{ fontWeight: 'bold' }}>
                          {label} Applied
                        </Typography>
                      );
                    })()}
                  </Box>
                )}

                <Divider sx={{ my: 2 }} />

                {formData.selectedDate && (() => {
                  const { usesWeekendRate, hourlyRate, fullDayRate } = getBookingRateInfo(formData.selectedDate);
                  const breakdown = pricingBreakdown;
                  const rateTierLabel = usesWeekendRate ? 'Weekend' : 'Weekday';

                  return (
                    <>
                      <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 1 }}>
                        <Typography variant="body2">
                          {formData.bookingType === 'hourly'
                            ? `Hourly Rate (${rateTierLabel})`
                            : `Full Day Rate (${rateTierLabel})`
                          }
                        </Typography>
                        <Typography variant="body2">
                          ${formData.bookingType === 'hourly' ? hourlyRate : fullDayRate}
                          {formData.bookingType === 'hourly' && ` × ${formData.duration}`}
                        </Typography>
                      </Box>
                      {breakdown?.items.map((item) => {
                        const multiplierText = formData.bookingType === 'fullday'
                          ? `x${item.percent.toFixed(2)}`
                          : `+${Math.round(item.percent * 100)}%`;
                        return (
                        <Box key={item.id} sx={{ display: 'flex', justifyContent: 'space-between', mb: 1 }}>
                          <Typography variant="body2" color="text.secondary">
                            {item.label} ({item.hours.toFixed(1)} hrs, {multiplierText})
                          </Typography>
                          <Typography variant="body2" color="text.secondary">
                            ${item.amount.toFixed(2)}
                          </Typography>
                        </Box>
                        );
                      })}
                      {breakdown && breakdown.items.length > 0 && (
                        <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 1 }}>
                          <Typography variant="body2" sx={{ fontWeight: 'bold' }}>
                            Fee Total
                          </Typography>
                          <Typography variant="body2" sx={{ fontWeight: 'bold' }}>
                            ${breakdown.surchargeTotal.toFixed(2)}
                          </Typography>
                        </Box>
                      )}
                    </>
                  );
                })()}

                <Divider sx={{ my: 2 }} />

                <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
                  <Typography variant="h6">Total</Typography>
                  <Typography variant="h6">${calculatedPrice}</Typography>
                </Box>

                <Alert severity="info" sx={{ mt: 2 }}>
                  Payment required to confirm booking. All bookings support local charities.
                </Alert>
              </CardContent>
            </Card>
          </Grid>
        </Grid>
        </Container>
      </Elements>
      
      {/* Rental Agreement Modal */}
      <RentalAgreement
        open={showRentalAgreement}
        onClose={handleAgreementClose}
        onAccept={handleAgreementAccept}
        formData={formData}
        calculatedPrice={calculatedPrice}
        damageDepositAmount={damageDepositStatus === 'ready' ? damageDepositAmount : null}
      />
    </LocalizationProvider>
  );
}
