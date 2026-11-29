import React from 'react';
import {
  Container,
  Typography,
  Box,
  Accordion,
  AccordionSummary,
  AccordionDetails,
  Link as MuiLink,
} from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';

const faqs = [
  {
    id: 'booking-process',
    question: 'How do I book the hall and when is payment due?',
    answer:
      'All bookings and payments are handled online at caphillhall.ca/book-now (we do not accept cash). Full rental payment is collected at booking, and you will receive an instant confirmation email. A temporary damage deposit hold (not a charge) is placed on your card up to 3 days before your event.',
  },
  {
    id: 'cancellation-policy',
    question: 'What is the cancellation policy and how do I cancel?',
    answer:
      'You can cancel directly online anytime at caphillhall.ca/my-bookings using your email address and a 6-digit verification code. Cancellations made 21 or more days before your event receive a 100% full refund. Cancellations made less than 21 days before your event incur a 50% cancellation fee (capped at $450). Any damage deposit hold is released automatically.',
  },
  {
    id: 'modify-booking',
    question: 'Can I modify or reschedule my booking?',
    answer:
      'Yes! Visit caphillhall.ca/my-bookings to reschedule or adjust your booking time directly online (subject to availability and our 10:00 PM end-time cutoff). If your new slot costs more, you pay the difference online. If your new slot costs less, the difference is refunded when you modify 21+ days before your original event; within 21 days, price-reduction refunds are frozen.',
  },
  {
    id: 'damage-deposit',
    question: 'How does the damage deposit hold work? What if my card declines?',
    answer:
      'Up to 3 days before your event, our system places a temporary authorization hold (not a charge) on your card on file: 150% of rental for first-time renters (100% for returning renters) on evenings after 6:00 PM and Fri–Sun ($500 minimum), or 50% for weekday daytime rentals. The hold automatically drops off after your event if the hall is left tidy and undamaged, though the Association may retain part or all of the deposit for damage, extra cleaning, or staying past your booked time. If your card declines (for example, an expired or replaced card), we email you a self-service link giving you 24 hours to update your card online before the booking is cancelled with no refund.',
  },
  {
    id: 'viewings',
    question: 'Can I view the hall before booking?',
    answer:
      'Yes! We host an open viewing on the first Thursday of every month from 5:00 PM to 7:00 PM — no appointment needed. Because we are volunteer-run, we do not offer private tours outside the monthly open viewing.',
  },
  {
    id: 'event-hours',
    question: 'What are the allowed event hours? Can we book past 10:00 PM?',
    answer:
      'All bookings must end by 10:00 PM, including cleanup and takedown. Due to community input and Burnaby noise bylaws, we do not accept bookings past 10:00 PM. Setup and cleanup time must be included in your booked hours — we do not allow early entry.',
  },
  {
    id: 'access-door-codes',
    question: 'How do I get into the hall on the day of my event?',
    answer:
      'There is no physical key. A personal door access code and entry instructions are emailed automatically 1–2 days before your event. Enter via the east entrance keypad (press the checkmark button first, then enter your code). Your code is active from 15 minutes before your booked start time until 15 minutes after your booked end time.',
  },
  {
    id: 'alcohol-policy',
    question: 'Are we allowed to serve alcohol or BYOB?',
    answer:
      'Alcohol is permitted only if you obtain a BC Special Event Permit (SEP) covering the full event (displayed on site) and have Serving It Right certification. Under BC Special Event Permit regulations, all alcohol must be purchased under the permit — guests cannot bring their own alcohol (no BYOB). Please verify exact conditions on your BC SEP. Food Safe certification is only required if your event is open to the public.',
  },
  {
    id: 'kitchen-dinnerware',
    question: 'What is in the kitchen? Are plates, utensils, or glassware provided?',
    answer:
      'The kitchen has an oven, fridge, sink, and dishwasher and is for re-heating only (no food preparation, and there is no freezer). Outside catering is welcome. The hall does NOT provide plates, cutlery/utensils, cookware, linens, or glassware — please bring your own.',
  },
  {
    id: 'av-equipment',
    question: 'Is there a projector, sound system, or WiFi?',
    answer:
      'The hall has a 4K 120" wall projector with Apple TV / AirPlay (controlled from a wall-mounted iPad kiosk) and free gigabit fiber WiFi (password included in your reminder email). We do NOT have an in-house sound system or microphones — please bring your own speaker, microphone, laptop, HDMI cables, and adapters.',
  },
  {
    id: 'capacity-furniture',
    question: 'What is the maximum capacity and what tables/chairs are included?',
    answer:
      'Maximum capacity is 140 people (comfortably seats 60–70 for dining/presentations). Included with your rental: 28 rectangular tables (72" × 30"), 19 round tables (60"), and 150 folding chairs. Renters are responsible for setting up, taking down, and stacking furniture. Hall furniture cannot be borrowed off-site.',
  },
  {
    id: 'decorations-policy',
    question: 'Can we decorate the hall?',
    answer:
      'Yes, with a few rules to protect the hall: no confetti, rice, glitter, beads, or nails/tacks/duct tape on walls or floors. Painter\'s tape is permitted only if fully removed without damaging paint. All decorations must be removed before your booked end time.',
  },
  {
    id: 'event-insurance',
    question: 'Do we need event liability insurance?',
    answer:
      'Yes, renters must carry $1,000,000 liability insurance for their event (property coverage is not required). Many renters use Duuo Event Insurance (duuo.ca), which typically takes a few minutes online.',
  },
  {
    id: 'setup-cleanup-time',
    question: 'What cleanup is expected after our event?',
    answer:
      'Setup and cleanup must happen within your booked hours. Our cleaning contractors sweep and mop the hall twice a week, so you do not need to deep-clean — just spot-clean spills, remove everything you brought in, stack tables and chairs, take out garbage/recycling, and follow the close-out checklist sent in your reminder email. A responsible adult (19+) must remain on site at all times.',
  },
  {
    id: 'parking-info',
    question: 'Is parking available?',
    answer:
      'Yes — there are 25 free on-site parking spaces right beside the hall, plus free residential street parking nearby.',
  },
];

export default function FAQPage() {
  return (
    <Container maxWidth="lg" sx={{ mt: 4, mb: 4 }}>
      <Typography variant="h3" component="h1" gutterBottom align="center">
        Frequently Asked Questions
      </Typography>
      <Typography variant="body1" align="center" color="text.secondary" sx={{ mb: 3 }}>
        Need to cancel, reschedule, or resend your confirmation? Visit{' '}
        <MuiLink href="/my-bookings">My Bookings</MuiLink> or review our{' '}
        <MuiLink href="/policies">Rental Agreement &amp; Policies</MuiLink>.
      </Typography>

      <Box sx={{ mt: 4 }}>
        {faqs.map((faq, index) => (
          <Accordion key={faq.id} defaultExpanded={index === 0}>
            <AccordionSummary
              expandIcon={<ExpandMoreIcon />}
              aria-controls={`${faq.id}-content`}
              id={`${faq.id}-header`}
            >
              <Typography variant="h6">{faq.question}</Typography>
            </AccordionSummary>
            <AccordionDetails>
              <Typography sx={{ color: 'text.secondary' }}>{faq.answer}</Typography>
            </AccordionDetails>
          </Accordion>
        ))}
      </Box>
    </Container>
  );
}
