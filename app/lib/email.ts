import fs from 'fs';
import path from 'path';
import { Resend } from 'resend';
import { format, toZonedTime } from 'date-fns-tz';
import { formatBookingTime, formatCalendarDate } from '../../lib/date-display';

const resend = new Resend(process.env.RESEND_API_KEY);

const lockPhotoPath = path.join(
  process.cwd(),
  'public',
  'images',
  'lock-photo-with-checkmark-icon.jpg',
);
let lockPhotoDataUrl: string | null = null;

function getLockPhotoDataUrl(): string | null {
  if (lockPhotoDataUrl !== null) {
    return lockPhotoDataUrl || null;
  }

  try {
    const file = fs.readFileSync(lockPhotoPath);
    const base64 = file.toString('base64');
    lockPhotoDataUrl = `data:image/jpeg;base64,${base64}`;
  } catch (error) {
    console.warn('Unable to load lock photo for email:', error);
    lockPhotoDataUrl = '';
  }

  return lockPhotoDataUrl || null;
}

export interface BookingData {
  name: string;
  email: string;
  phone: string;
  organization?: string;
  eventType: string;
  guestCount: string;
  specialRequirements?: string;
  selectedDate: string;
  startTime: string;
  bookingType: 'hourly' | 'fullday';
  duration: number;
  earlyAccessOption?: 'none' | 'standard' | 'extra';
  lateAccessOption?: 'none' | 'standard' | 'after_midnight';
}

export interface PricingBreakdownItem {
  id: string;
  label: string;
  hours: number;
  percent: number;
  amount: number;
}

export interface BookingConfirmation {
  bookingRef: string;
  bookingData: BookingData;
  calculatedPrice: number;
  startDateTime: string;
  endDateTime: string;
  comped?: boolean;
  pricingBreakdown?: PricingBreakdownItem[];
  surchargeTotal?: number;
  /** Stored damage_deposit_amount (hold, not a charge). Omitted/null when no hold will be placed. */
  damageDepositAmount?: number | null;
}

export async function sendBookingConfirmation(confirmation: BookingConfirmation) {
  try {
    // Customer confirmation email
    await resend.emails.send({
      from: 'Capitol Hill Hall <info@caphillhall.ca>',
      to: [confirmation.bookingData.email],
      subject: `Booking Confirmed - ${confirmation.bookingRef}`,
      html: generateCustomerEmailHTML(confirmation),
    });

    // Management notification email
    await resend.emails.send({
      from: 'Capitol Hill Hall <info@caphillhall.ca>',
      to: ['capitol.hill.hall@gmail.com'], // Hall management email
      subject: `New Booking: ${confirmation.bookingData.eventType} - ${confirmation.bookingRef}`,
      html: generateManagementEmailHTML(confirmation),
    });

    console.log('Booking confirmation emails sent successfully');
    return { success: true };
  } catch (error) {
    console.error('Error sending booking confirmation emails:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

export async function sendEventReminder(bookingData: {
  bookingRef: string;
  customerName: string;
  customerEmail: string;
  eventType: string;
  selectedDate: string;
  startTime: string;
  endTime: string;
  guestCount: number;
  specialRequirements?: string;
  organization?: string;
  accessCode?: string;
}) {
  try {
    await resend.emails.send({
      from: 'Capitol Hill Hall <info@caphillhall.ca>',
      to: [bookingData.customerEmail],
      subject: `Event Reminder - ${bookingData.bookingRef} - Coming Up!`,
      html: generateReminderEmailHTML(bookingData),
    });

    console.log('Event reminder email sent successfully');
    return { success: true };
  } catch (error) {
    console.error('Error sending event reminder email:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

export async function sendPostEventFollowUp(bookingData: {
  bookingRef: string;
  customerName: string;
  customerEmail: string;
  eventType: string;
  selectedDate: string;
  startTime: string;
  endTime: string;
  guestCount: number;
  specialRequirements?: string;
  organization?: string;
}) {
  try {
    await resend.emails.send({
      from: 'Capitol Hill Hall <info@caphillhall.ca>',
      to: [bookingData.customerEmail],
      subject: `Thank you for your event! - ${bookingData.bookingRef}`,
      html: generateFollowUpEmailHTML(bookingData),
    });

    console.log('Post-event follow-up email sent successfully');
    return { success: true };
  } catch (error) {
    console.error('Error sending post-event follow-up email:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

function generateCustomerEmailHTML(confirmation: BookingConfirmation): string {
  const { bookingRef, bookingData, calculatedPrice, startDateTime, endDateTime } = confirmation;
  const vancouverTimezone = 'America/Vancouver';
  const isComped = confirmation.comped || calculatedPrice === 0;
  const feeRows = confirmation.pricingBreakdown?.length
    ? confirmation.pricingBreakdown
        .map((item) => `
          <div class="detail-row">
            <span class="detail-label">${item.label} (${item.hours.toFixed(1)} hrs)</span>
            <span>$${item.amount.toFixed(2)} CAD</span>
          </div>
        `)
        .join('')
    : '';
  const feeTotalRow = confirmation.surchargeTotal && confirmation.surchargeTotal > 0
    ? `
        <div class="detail-row">
          <span class="detail-label">Fee Total:</span>
          <span>$${confirmation.surchargeTotal.toFixed(2)} CAD</span>
        </div>
      `
    : '';
  
  // Convert UTC times to Vancouver timezone for display
  const startDateVancouver = toZonedTime(new Date(startDateTime), vancouverTimezone);
  const endDateVancouver = toZonedTime(new Date(endDateTime), vancouverTimezone);
  
  const startDate = format(startDateVancouver, 'EEEE, MMMM d, yyyy', { timeZone: vancouverTimezone });
  
  const startTime = format(startDateVancouver, 'h:mm a', { timeZone: vancouverTimezone });
  
  const endTime = format(endDateVancouver, 'h:mm a', { timeZone: vancouverTimezone });

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>Booking Confirmation - Capitol Hill Hall</title>
      <style>
        body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px; }
        .header { background-color: #2c5aa0; color: white; padding: 20px; text-align: center; border-radius: 8px 8px 0 0; }
        .logo { max-width: 150px; height: auto; margin-bottom: 15px; }
        .content { background-color: #f9f9f9; padding: 30px; border-radius: 0 0 8px 8px; }
        .booking-details { background-color: white; padding: 20px; border-radius: 8px; margin: 20px 0; }
        .detail-row { display: flex; justify-content: space-between; margin: 10px 0; padding: 8px 0; border-bottom: 1px solid #eee; }
        .detail-label { font-weight: bold; }
        .total { font-size: 18px; font-weight: bold; color: #2c5aa0; border-top: 2px solid #2c5aa0; padding-top: 10px; }
        .footer { text-align: center; margin-top: 30px; color: #666; font-size: 14px; }
        .cta { background-color: #2c5aa0; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; display: inline-block; margin: 20px 0; }
      </style>
    </head>
    <body>
      <div class="header">
        <img src="https://caphillhall.ca/logo.png" alt="Capitol Hill Hall Logo" style="max-width: 150px; height: auto; margin-bottom: 15px;" />
        <h1>🎉 Booking Confirmed!</h1>
        <p>Thank you for choosing Capitol Hill Hall</p>
      </div>
      
      <div class="content">
        <h2>Booking Details</h2>
        <div class="booking-details">
          <div class="detail-row">
            <span class="detail-label">Booking Reference:</span>
            <span>${bookingRef}</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">Event Type:</span>
            <span>${bookingData.eventType}</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">Date:</span>
            <span>${startDate}</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">Time:</span>
            <span>${startTime} - ${endTime}</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">Duration:</span>
            <span>${bookingData.bookingType === 'hourly' ? `${bookingData.duration} hours` : 'Full day'}</span>
          </div>
          ${feeRows}
          ${feeTotalRow}
          <div class="detail-row">
            <span class="detail-label">Guest Count:</span>
            <span>${bookingData.guestCount} people</span>
          </div>
          ${bookingData.organization ? `
          <div class="detail-row">
            <span class="detail-label">Organization:</span>
            <span>${bookingData.organization}</span>
          </div>
          ` : ''}
          ${bookingData.specialRequirements ? `
          <div class="detail-row">
            <span class="detail-label">Special Requirements:</span>
            <span>${bookingData.specialRequirements}</span>
          </div>
          ` : ''}
          <div class="detail-row total">
            <span>Total Amount Paid:</span>
            <span>$${calculatedPrice.toFixed(2)} CAD${isComped ? ' (Comped)' : ''}</span>
          </div>
          ${confirmation.damageDepositAmount ? `
          <div class="detail-row">
            <span class="detail-label">Damage Deposit Hold:</span>
            <span>$${confirmation.damageDepositAmount.toFixed(2)} CAD (a hold on your card placed up to 3 days before your event, not a charge)</span>
          </div>
          ` : ''}
        </div>

        <h3>What's Next?</h3>
        <p>Your booking has been confirmed and added to our calendar. You will receive a reminder email 24 hours before your event.</p>
        
        <p><strong>Important Notes:</strong></p>
        <ul>
          <li>Please arrive 15 minutes before your scheduled start time</li>
          <li>Kitchen facilities are available for re-heating only (no food preparation)</li>
          <li>Free WiFi is available on site</li>
          <li>Parking is available for 25 vehicles</li>
        </ul>

        <div style="text-align: center;">
          <a href="https://caphillhall.ca/availability" class="cta">View Calendar</a>
          <a href="https://caphillhall.ca/my-bookings" class="cta" style="background-color: #28a745; margin-left: 10px;">Manage My Booking</a>
        </div>

        <div class="footer">
          <p><strong>Capitol Hill Hall</strong><br>
          📧 info@caphillhall.ca | 📞 (604) 500-9505<br>
          🌐 <a href="https://caphillhall.ca">caphillhall.ca</a></p>
          <p><em>Your rental helps support local charities in our community!</em></p>
        </div>
      </div>
    </body>
    </html>
  `;
}

function generateManagementEmailHTML(confirmation: BookingConfirmation): string {
  const { bookingRef, bookingData, calculatedPrice, startDateTime, endDateTime } = confirmation;
  const vancouverTimezone = 'America/Vancouver';
  const isComped = confirmation.comped || calculatedPrice === 0;
  const feeRows = confirmation.pricingBreakdown?.length
    ? confirmation.pricingBreakdown
        .map((item) => `
          <div class="detail-row">
            <span class="detail-label">${item.label} (${item.hours.toFixed(1)} hrs)</span>
            <span>$${item.amount.toFixed(2)} CAD</span>
          </div>
        `)
        .join('')
    : '';
  const feeTotalRow = confirmation.surchargeTotal && confirmation.surchargeTotal > 0
    ? `
        <div class="detail-row">
          <span class="detail-label">Fee Total:</span>
          <span>$${confirmation.surchargeTotal.toFixed(2)} CAD</span>
        </div>
      `
    : '';
  
  // Convert UTC times to Vancouver timezone for display
  const startDateVancouver = toZonedTime(new Date(startDateTime), vancouverTimezone);
  const endDateVancouver = toZonedTime(new Date(endDateTime), vancouverTimezone);
  
  const startDate = format(startDateVancouver, 'EEEE, MMMM d, yyyy', { timeZone: vancouverTimezone });
  
  const startTime = format(startDateVancouver, 'h:mm a', { timeZone: vancouverTimezone });
  
  const endTime = format(endDateVancouver, 'h:mm a', { timeZone: vancouverTimezone });

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>New Booking - ${bookingRef}</title>
      <style>
        body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px; }
        .header { background-color: #d32f2f; color: white; padding: 20px; text-align: center; border-radius: 8px 8px 0 0; }
        .content { background-color: #f9f9f9; padding: 30px; border-radius: 0 0 8px 8px; }
        .booking-details { background-color: white; padding: 20px; border-radius: 8px; margin: 20px 0; }
        .detail-row { display: flex; justify-content: space-between; margin: 10px 0; padding: 8px 0; border-bottom: 1px solid #eee; }
        .detail-label { font-weight: bold; }
        .contact-info { background-color: #e3f2fd; padding: 15px; border-radius: 8px; margin: 15px 0; }
        .total { font-size: 18px; font-weight: bold; color: #d32f2f; border-top: 2px solid #d32f2f; padding-top: 10px; }
      </style>
    </head>
    <body>
      <div class="header">
        <img src="https://caphillhall.ca/logo.png" alt="Capitol Hill Hall Logo" style="max-width: 150px; height: auto; margin-bottom: 15px;" />
        <h1>📅 New Booking Received</h1>
        <p>Booking Reference: ${bookingRef}</p>
      </div>
      
      <div class="content">
        <h2>Event Details</h2>
        <div class="booking-details">
          <div class="detail-row">
            <span class="detail-label">Event Type:</span>
            <span>${bookingData.eventType}</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">Date:</span>
            <span>${startDate}</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">Time:</span>
            <span>${startTime} - ${endTime}</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">Duration:</span>
            <span>${bookingData.bookingType === 'hourly' ? `${bookingData.duration} hours` : 'Full day'}</span>
          </div>
          ${feeRows}
          ${feeTotalRow}
          <div class="detail-row">
            <span class="detail-label">Guest Count:</span>
            <span>${bookingData.guestCount} people</span>
          </div>
          <div class="detail-row total">
            <span>Revenue:</span>
            <span>$${calculatedPrice.toFixed(2)} CAD${isComped ? ' (Comped)' : ''}</span>
          </div>
        </div>

        <div class="contact-info">
          <h3>Contact Information</h3>
          <p><strong>Name:</strong> ${bookingData.name}</p>
          <p><strong>Email:</strong> ${bookingData.email}</p>
          <p><strong>Phone:</strong> ${bookingData.phone}</p>
          ${bookingData.organization ? `<p><strong>Organization:</strong> ${bookingData.organization}</p>` : ''}
          ${bookingData.specialRequirements ? `<p><strong>Special Requirements:</strong> ${bookingData.specialRequirements}</p>` : ''}
        </div>

        <p><strong>Action Required:</strong> This booking has been automatically added to the Google Calendar. No further action needed unless there are special requirements to address.</p>
      </div>
    </body>
    </html>
  `;
}

function generateReminderEmailHTML(bookingData: {
  bookingRef: string;
  customerName: string;
  customerEmail: string;
  eventType: string;
  selectedDate: string;
  startTime: string;
  endTime: string;
  guestCount: number;
  specialRequirements?: string;
  organization?: string;
  accessCode?: string;
}): string {
  const lockPhotoSrc =
    getLockPhotoDataUrl() || 'https://caphillhall.ca/images/lock-photo-with-checkmark-icon.jpg';

  const eventDate = formatCalendarDate(bookingData.selectedDate);
  const startTime = formatBookingTime(bookingData.startTime);
  const endTime = formatBookingTime(bookingData.endTime);

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>Event Reminder - Capitol Hill Hall</title>
      <style>
        body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px; }
        .header { background-color: #ff9800; color: white; padding: 20px; text-align: center; border-radius: 8px 8px 0 0; }
        .content { background-color: #f9f9f9; padding: 30px; border-radius: 0 0 8px 8px; }
        .event-details { background-color: white; padding: 20px; border-radius: 8px; margin: 20px 0; }
        .detail-row { display: flex; justify-content: space-between; margin: 10px 0; padding: 8px 0; border-bottom: 1px solid #eee; }
        .detail-label { font-weight: bold; }
        .important { background-color: #fff3cd; padding: 15px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #ffc107; }
        .checklist { background-color: #e8f5e8; padding: 15px; border-radius: 8px; margin: 20px 0; }
        .footer { text-align: center; margin-top: 30px; color: #666; font-size: 14px; }
        .cta { background-color: #2c5aa0; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; display: inline-block; margin: 20px 0; }
      </style>
    </head>
    <body>
      <div class="header">
        <img src="https://caphillhall.ca/logo.png" alt="Capitol Hill Hall Logo" style="max-width: 150px; height: auto; margin-bottom: 15px;" />
        <h1>📅 Event Reminder</h1>
        <p>Your event is coming up!</p>
      </div>
      
      <div class="content">
        <h2>Hello ${bookingData.customerName}!</h2>
        <p>This is a friendly reminder that your <strong>${bookingData.eventType}</strong> is coming up soon at Capitol Hill Hall.</p>
        
        <div class="event-details">
          <h3>Event Details</h3>
          <div class="detail-row">
            <span class="detail-label">Booking Reference:</span>
            <span>${bookingData.bookingRef}</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">Event Type:</span>
            <span>${bookingData.eventType}</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">Date:</span>
            <span>${eventDate}</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">Time:</span>
            <span>${startTime} - ${endTime}</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">Guest Count:</span>
            <span>${bookingData.guestCount} people</span>
          </div>
          ${bookingData.organization ? `
          <div class="detail-row">
            <span class="detail-label">Organization:</span>
            <span>${bookingData.organization}</span>
          </div>
          ` : ''}
          ${bookingData.specialRequirements ? `
          <div class="detail-row">
            <span class="detail-label">Special Requirements:</span>
            <span>${bookingData.specialRequirements}</span>
          </div>
          ` : ''}
        </div>

        ${bookingData.accessCode ? `
        <div class="access-code" style="background-color: #e8f5e8; padding: 20px; border-radius: 8px; margin: 20px 0; text-align: center; border: 2px solid #4caf50;">
          <h3 style="color: #2e7d32; margin-top: 0;">🔑 Your Door Access Code</h3>
          <div style="font-size: 32px; font-weight: bold; color: #1b5e20; letter-spacing: 3px; margin: 15px 0; font-family: 'Courier New', monospace; background-color: white; padding: 15px; border-radius: 6px; border: 2px dashed #4caf50;">
            ${bookingData.accessCode}
          </div>
          <p style="margin: 10px 0; color: #2e7d32;"><strong>Valid:</strong> 15 minutes before your event until 15 minutes after</p>
          <p style="margin: 5px 0; color: #2e7d32; font-size: 14px;">Use this code on the smart locks at the EAST entrance and kitchen. Press the checkmark button first, then enter the code.</p>
          <img src="${lockPhotoSrc}" alt="Keypad checkmark button location" style="max-width: 33%; height: auto; margin-top: 12px; border-radius: 6px; border: 1px solid #c8e6c9;" />
        </div>
        ` : `
        <div class="access-fallback" style="background-color: #fff3cd; padding: 15px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #ffc107;">
          <h3 style="color: #856404; margin-top: 0;">🔑 Door Access</h3>
          <p style="margin: 5px 0; color: #856404;">Please contact us at <strong>info@caphillhall.ca</strong> for your door access code.</p>
        </div>
        `}

        <div class="important">
          <h3>⚠️ Important Reminders</h3>
          <ul>
            <li><strong>Arrival Time:</strong> Please arrive 15 minutes before your scheduled start time</li>
            <li><strong>Parking:</strong> 25 free parking spaces available on site</li>
            <li><strong>WiFi:</strong> High-speed gigabit fiber WiFi is available (password will be provided on site)</li>
          </ul>
        </div>

        <div class="checklist">
          <h3>✅ Pre-Event Checklist</h3>
          <ul>
            <li>Review your event setup requirements</li>
            <li>Confirm guest count and any special needs</li>
            <li>Plan your arrival time (15 minutes early)</li>
            <li>Bring any decorations or materials you need</li>
            <li>Review cleanup responsibilities</li>
          </ul>
        </div>

        <div class="important">
          <h3>📋 Setup & Cleanup</h3>
          <p><strong>Setup:</strong> Chairs and tables are provided. You are responsible for setup, takedown, and stacking.</p>
          <p><strong>Kitchen:</strong> Available for re-heating only (no food preparation allowed).</p>
          <p><strong>Cleanup:</strong> Hall must be tidied and vacated by your booked end time. Just clean up after yourselves — see the renter close-out checklist below.</p>
        </div>

        <div class="checklist">
          <h3>🧹 Renter Close-Out Checklist</h3>
          <p><strong>Good news:</strong> Our cleaning contractors visit the Hall <strong>twice a week</strong> for regular sweeping, mopping, and deep cleaning. You do <strong>not</strong> need to deep-clean — please just clean up after yourselves, remove anything you brought in, and leave the Hall tidy and secure before you leave.</p>

          <h4>General</h4>
          <ul>
            <li>Remove all decorations and anything you brought in (signs, balloons, supplies, leftover food, etc.)</li>
            <li>Pick up and remove any confetti, tape, glitter, beads, rice, or similar items (a reminder: these are not permitted in the Hall)</li>
            <li>Spot clean any spills, food, drink, or other large messes you or your guests created</li>
          </ul>

          <h4>Entryway</h4>
          <ul>
            <li>Pick up any obvious litter or items left behind</li>
            <li>Door wedge left in entryway</li>
            <li>Double doors to Main Hall closed</li>
            <li>Entry doors closed and locked</li>
            <li>Entry door key left at office door, exit via Fire Exit door</li>
          </ul>

          <h4>Main Hall</h4>
          <ul>
            <li>Spot clean any spills or food/drink messes (a damp cloth is fine — no need to mop the entire floor)</li>
            <li>Wipe down tables and chairs only if visibly soiled</li>
            <li>Chairs nested (50 per trolley)</li>
            <li>Rectangular tables stored on end in Northwest corner cupboard</li>
            <li>Round tables stored on edge in dollies (9-10 per dolly) in North wall cupboard</li>
            <li>Ladder returned to cupboard with round tables</li>
            <li>Fire door closed and locked</li>
            <li>Windows closed and locked, blinds closed</li>
            <li>Ceiling fans turned off (switch on South wall doorway)</li>
            <li>Furnace control set to max 25°C during cold months, 15°C when leaving</li>
            <li>All lights switched off</li>
          </ul>

          <h4>Kitchen</h4>
          <ul>
            <li>Spot clean any spills (no need to wet mop or sweep the entire floor)</li>
            <li>Wipe down counters, sink, fridge, stovetop, and oven if you used them — leave them as you found them</li>
            <li>Range knobs turned to off position</li>
            <li>Exhaust hood fan and light turned off</li>
            <li>Fridge doors closed</li>
            <li>All dishes removed from dishwasher</li>
            <li>Garbage containers emptied</li>
            <li>Wastepaper items in yellow recycling bin outside fire door</li>
            <li>Plastic and metal recycling in blue bin outside fire door</li>
            <li>Garbage in green waste bin in parking area</li>
          </ul>

          <h4>Washrooms</h4>
          <ul>
            <li>Spot clean any obvious spills or messes (contractors handle regular floor cleaning)</li>
            <li>Trash bins emptied</li>
            <li>Paper items in yellow recycling bin outside fire door</li>
            <li>Garbage (diapers, sanitary products) in green waste bin in parking area</li>
          </ul>

          <p style="font-size: 13px; color: #555; margin-top: 12px;"><em>The renter cleaning standard is not the same as the contractor cleaning standard — we just ask that you leave things tidy for the next user.</em></p>
        </div>

        <div style="text-align: center;">
          <a href="https://caphillhall.ca/contact" class="cta">Contact Us</a>
        </div>

        <div class="footer">
          <p><strong>Capitol Hill Hall</strong><br>
          📧 info@caphillhall.ca | 📞 (604) 500-9505<br>
          🌐 <a href="https://caphillhall.ca">caphillhall.ca</a></p>
          <p><em>We're excited to host your event!</em></p>
        </div>
      </div>
    </body>
    </html>
  `;
}

function generateFollowUpEmailHTML(bookingData: {
  bookingRef: string;
  customerName: string;
  customerEmail: string;
  eventType: string;
  selectedDate: string;
  startTime: string;
  endTime: string;
  guestCount: number;
  specialRequirements?: string;
  organization?: string;
}): string {
  const eventDate = formatCalendarDate(bookingData.selectedDate);
  const startTime = formatBookingTime(bookingData.startTime);
  const endTime = formatBookingTime(bookingData.endTime);

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>Thank You - Capitol Hill Hall</title>
      <style>
        body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px; }
        .header { background-color: #2c5aa0; color: white; padding: 20px; text-align: center; border-radius: 8px 8px 0 0; }
        .content { background-color: #f9f9f9; padding: 30px; border-radius: 0 0 8px 8px; }
        .event-details { background-color: white; padding: 20px; border-radius: 8px; margin: 20px 0; }
        .detail-row { display: flex; justify-content: space-between; margin: 10px 0; padding: 8px 0; border-bottom: 1px solid #eee; }
        .detail-label { font-weight: bold; }
        .feedback-section { background-color: #e8f5e8; padding: 20px; border-radius: 8px; margin: 20px 0; }
        .testimonial-section { background-color: #fff3cd; padding: 20px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #ffc107; }
        .cta-section { background-color: #f0f8ff; padding: 20px; border-radius: 8px; margin: 20px 0; text-align: center; }
        .footer { text-align: center; margin-top: 30px; color: #666; font-size: 14px; }
        .cta { background-color: #2c5aa0; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; display: inline-block; margin: 10px; }
        .feedback-link { background-color: #28a745; color: white; padding: 10px 20px; text-decoration: none; border-radius: 6px; display: inline-block; margin: 10px; }
        .testimonial-link { background-color: #ffc107; color: #333; padding: 10px 20px; text-decoration: none; border-radius: 6px; display: inline-block; margin: 10px; }
      </style>
    </head>
    <body>
      <div class="header">
        <img src="https://caphillhall.ca/logo.png" alt="Capitol Hill Hall Logo" style="max-width: 150px; height: auto; margin-bottom: 15px;" />
        <h1>🎉 Thank You!</h1>
        <p>We hope your event was a success!</p>
      </div>
      
      <div class="content">
        <h2>Hello ${bookingData.customerName}!</h2>
        <p>Thank you for choosing Capitol Hill Hall for your <strong>${bookingData.eventType}</strong>. We hope you and your ${bookingData.guestCount} guests had a wonderful time!</p>
        
        <div class="event-details">
          <h3>Your Event Details</h3>
          <div class="detail-row">
            <span class="detail-label">Booking Reference:</span>
            <span>${bookingData.bookingRef}</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">Event Type:</span>
            <span>${bookingData.eventType}</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">Date:</span>
            <span>${eventDate}</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">Time:</span>
            <span>${startTime} - ${endTime}</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">Guest Count:</span>
            <span>${bookingData.guestCount} people</span>
          </div>
          ${bookingData.organization ? `
          <div class="detail-row">
            <span class="detail-label">Organization:</span>
            <span>${bookingData.organization}</span>
          </div>
          ` : ''}
        </div>

        <div class="feedback-section">
          <h3>📝 We'd Love Your Feedback!</h3>
          <p>Your experience matters to us! Please take a moment to share your thoughts about your event at Capitol Hill Hall.</p>
          <div style="text-align: center;">
            <a href="https://caphillhall.ca/feedback?booking=${bookingData.bookingRef}" class="feedback-link">
              Share Your Feedback
            </a>
          </div>
          <p style="font-size: 14px; color: #666; margin-top: 15px;">
            Your feedback helps us improve our services and helps other customers make informed decisions.
          </p>
        </div>

        <div class="testimonial-section">
          <h3>⭐ Share Your Experience</h3>
          <p>If you had a great experience, we'd be honored if you could share a testimonial with us!</p>
          <div style="text-align: center;">
            <a href="mailto:capitol.hill.hall@gmail.com?subject=Testimonial for ${bookingData.eventType} - ${bookingData.bookingRef}" class="testimonial-link">
              Write a Testimonial
            </a>
          </div>
          <p style="font-size: 14px; color: #666; margin-top: 15px;">
            Testimonials help us showcase the quality of our venue to future customers.
          </p>
        </div>

        <div class="cta-section">
          <h3>🔄 Book Your Next Event</h3>
          <p>Planning another celebration? We'd love to host you again!</p>
          <div style="text-align: center;">
            <a href="https://caphillhall.ca/book-now" class="cta">
              Book Again
            </a>
            <a href="https://caphillhall.ca/rates" class="cta">
              View Rates
            </a>
          </div>
        </div>

        <div style="background-color: #f8f9fa; padding: 15px; border-radius: 8px; margin: 20px 0;">
          <h3>💡 Quick Tips for Future Events</h3>
          <ul style="margin: 10px 0; padding-left: 20px;">
            <li>Book early for popular dates and times</li>
            <li>Consider our full-day rates for longer celebrations</li>
            <li>Check out our <a href="https://caphillhall.ca/gallery">photo gallery</a> for setup inspiration</li>
            <li>Follow us on social media for special offers and updates</li>
          </ul>
        </div>

        <div class="footer">
          <p><strong>Capitol Hill Hall</strong><br>
          📧 capitol.hill.hall@gmail.com | 📞 (604) 500-9505<br>
          🌐 <a href="https://caphillhall.ca">caphillhall.ca</a></p>
          <p><em>Thank you for supporting our community hall and local charities!</em></p>
        </div>
      </div>
    </body>
    </html>
  `;
}

export async function sendDamageDepositAuthNotification(data: {
  customerName: string;
  customerEmail: string;
  bookingRef: string;
  eventDate: string;
  damageDepositAmount: number;
  eventType: string;
}, options: { idempotencyKey?: string } = {}) {
  try {
    const { error } = await resend.emails.send({
      from: 'Capitol Hill Hall <info@caphillhall.ca>',
      to: [data.customerEmail],
      subject: `Damage Deposit Hold Placed - ${data.bookingRef}`,
      html: generateDamageDepositEmailHTML(data),
    }, options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : undefined);
    if (error) throw new Error(error.message);

    console.log('Damage deposit notification email sent successfully');
    return { success: true };
  } catch (error) {
    console.error('Error sending damage deposit notification email:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

function generateDamageDepositEmailHTML(data: {
  customerName: string;
  customerEmail: string;
  bookingRef: string;
  eventDate: string;
  damageDepositAmount: number;
  eventType: string;
}): string {
  const eventDate = formatCalendarDate(data.eventDate);

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>Damage Deposit Hold - Capitol Hill Hall</title>
      <style>
        body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px; }
        .header { background-color: #2c5aa0; color: white; padding: 20px; text-align: center; border-radius: 8px 8px 0 0; }
        .content { background-color: #f9f9f9; padding: 30px; border-radius: 0 0 8px 8px; }
        .info-box { background-color: white; padding: 20px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #2c5aa0; }
        .detail-row { display: flex; justify-content: space-between; margin: 10px 0; padding: 8px 0; border-bottom: 1px solid #eee; }
        .detail-label { font-weight: bold; }
        .important { background-color: #e3f2fd; padding: 20px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #1976d2; }
        .footer { text-align: center; margin-top: 30px; color: #666; font-size: 14px; }
        .amount { font-size: 24px; font-weight: bold; color: #2c5aa0; text-align: center; padding: 15px; background-color: #e3f2fd; border-radius: 8px; margin: 20px 0; }
      </style>
    </head>
    <body>
      <div class="header">
        <img src="https://caphillhall.ca/logo.png" alt="Capitol Hill Hall Logo" style="max-width: 150px; height: auto; margin-bottom: 15px;" />
        <h1>🔒 Damage Deposit Hold Placed</h1>
        <p>Your event is coming up soon!</p>
      </div>
      
      <div class="content">
        <h2>Hello ${data.customerName}!</h2>
        <p>Your <strong>${data.eventType}</strong> at Capitol Hill Hall is scheduled for <strong>${eventDate}</strong>.</p>
        
        <p>As part of our standard booking process, we've placed a <strong>temporary hold</strong> on your payment method for the damage deposit.</p>

        <div class="amount">
          $${data.damageDepositAmount.toFixed(2)} CAD
        </div>

        <div class="info-box">
          <h3>📋 What This Means</h3>
          <div class="detail-row">
            <span class="detail-label">Hold Type:</span>
            <span>Temporary Authorization</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">Amount:</span>
            <span>$${data.damageDepositAmount.toFixed(2)} CAD</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">Status:</span>
            <span>Authorized (not charged)</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">Booking Reference:</span>
            <span>${data.bookingRef}</span>
          </div>
        </div>

        <div class="important">
          <h3>✅ Important Information</h3>
          <p><strong>This is a temporary hold, not a charge.</strong> You will see this amount as "pending" on your card, but it has not been charged to your account.</p>
          
          <p><strong>What happens next:</strong></p>
          <ul>
            <li><strong>If there is no damage:</strong> The hold will be automatically released within 2-4 business days after your event. You will not be charged.</li>
            <li><strong>If damage occurs:</strong> Only then will the hold be captured (charged) to cover repair or cleaning costs. Any unused portion will be released.</li>
          </ul>

          <p><strong>Hold Duration:</strong> The hold typically lasts up to 7 days. If we don't capture it, it will automatically expire and disappear from your card.</p>
        </div>

        <div class="info-box">
          <h3>🏛️ Hall Care Expectations</h3>
          <p>To ensure your deposit is fully released, please:</p>
          <ul>
            <li>Clean up after yourselves per the renter close-out checklist (no deep-cleaning required — our contractors handle that twice a week)</li>
            <li>Remove any confetti, tape, decorations, and anything else you brought in</li>
            <li>Spot clean any spills or large messes</li>
            <li>Leave the hall tidy and secure</li>
            <li>Report any accidental damage immediately</li>
            <li>Ensure all items are removed by your booked end time</li>
          </ul>
          <p style="font-size: 14px; color: #666; margin-top: 10px;">
            <em>Most events have no issues and the hold is released automatically. We're here to help if you have any questions!</em>
          </p>
        </div>

        <div style="background-color: #fff3cd; padding: 15px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #ffc107;">
          <p><strong>💳 Note About Your Card Statement:</strong></p>
          <p>You may see this as a "pending" transaction on your card. This is normal and expected. The amount is reserved but not charged.</p>
        </div>

        <div style="text-align: center; margin: 30px 0;">
          <p><strong>Questions about the damage deposit?</strong></p>
          <p>Contact us at: 📧 info@caphillhall.ca | 📞 (604) 500-9505</p>
        </div>

        <div class="footer">
          <p><strong>Capitol Hill Hall</strong><br>
          📧 info@caphillhall.ca | 📞 (604) 500-9505<br>
          🌐 <a href="https://caphillhall.ca">caphillhall.ca</a></p>
          <p><em>Thank you for choosing Capitol Hill Hall!</em></p>
        </div>
      </div>
    </body>
    </html>
  `;
}

export async function sendFeedbackEmail(feedbackData: {
  name: string | null;
  email: string | null;
  bookingRef: string | null;
  ratings: {
    cleanliness: number;
    valueForMoney: number;
    easeOfBooking: number;
    amenitiesAvailable: number;
    buildingAccessCode: number;
    responsivenessOfStaff: number;
    overallSatisfaction: number;
  };
  improvements: {
    cleanliness: string | null;
    valueForMoney: string | null;
    easeOfBooking: string | null;
    amenitiesAvailable: string | null;
    buildingAccessCode: string | null;
    responsivenessOfStaff: string | null;
    overallSatisfaction: string | null;
  };
  generalFeedback: string | null;
}) {
  try {
    if (!process.env.RESEND_API_KEY) {
      console.error('RESEND_API_KEY is not configured');
      return { success: false, error: 'Email service not configured' };
    }

    // Build subject with name and/or booking reference
    let subjectParts = ['Feedback Received'];
    if (feedbackData.name) {
      subjectParts.push(`from ${feedbackData.name}`);
    }
    if (feedbackData.bookingRef) {
      subjectParts.push(`(${feedbackData.bookingRef})`);
    }
    const subject = subjectParts.join(' ');
    
    const result = await resend.emails.send({
      from: 'Capitol Hill Hall <info@caphillhall.ca>',
      to: ['info@caphillhall.ca'],
      subject,
      html: generateFeedbackEmailHTML(feedbackData),
    });

    if (result.error) {
      console.error('Resend API error:', result.error);
      return { success: false, error: result.error.message || 'Failed to send email' };
    }

    console.log('Feedback email sent successfully');
    return { success: true };
  } catch (error) {
    console.error('Error sending feedback email:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

function generateFeedbackEmailHTML(feedbackData: {
  name: string | null;
  email: string | null;
  bookingRef: string | null;
  ratings: {
    cleanliness: number;
    valueForMoney: number;
    easeOfBooking: number;
    amenitiesAvailable: number;
    buildingAccessCode: number;
    responsivenessOfStaff: number;
    overallSatisfaction: number;
  };
  improvements: {
    cleanliness: string | null;
    valueForMoney: string | null;
    easeOfBooking: string | null;
    amenitiesAvailable: string | null;
    buildingAccessCode: string | null;
    responsivenessOfStaff: string | null;
    overallSatisfaction: string | null;
  };
  generalFeedback: string | null;
}): string {
  const getRatingStars = (rating: number) => {
    return '⭐'.repeat(rating) + '○'.repeat(5 - rating);
  };

  // Escape HTML to prevent XSS and ensure proper rendering
  const escapeHtml = (text: string | null): string => {
    if (!text) return '';
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  };

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>Feedback Received${feedbackData.bookingRef ? ` - ${feedbackData.bookingRef}` : ''}</title>
      <style>
        body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 700px; margin: 0 auto; padding: 20px; }
        .header { background-color: #2c5aa0; color: white; padding: 20px; text-align: center; border-radius: 8px 8px 0 0; }
        .content { background-color: #f9f9f9; padding: 30px; border-radius: 0 0 8px 8px; }
        .section { background-color: white; padding: 20px; border-radius: 8px; margin: 20px 0; }
        .detail-row { display: flex; justify-content: space-between; margin: 10px 0; padding: 8px 0; border-bottom: 1px solid #eee; }
        .detail-label { font-weight: bold; }
        .rating-row { display: flex; justify-content: space-between; align-items: center; margin: 15px 0; padding: 10px; background-color: #f5f5f5; border-radius: 4px; }
        .rating-label { font-weight: bold; flex: 1; }
        .rating-value { font-size: 18px; }
        .improvement-box { background-color: #fff3cd; padding: 15px; border-radius: 8px; margin: 10px 0; border-left: 4px solid #ffc107; }
        .improvement-label { font-weight: bold; color: #856404; margin-bottom: 5px; }
        .improvement-text { color: #856404; }
        .general-feedback-box { background-color: #e8f5e8; padding: 15px; border-radius: 8px; margin: 10px 0; }
        .footer { text-align: center; margin-top: 30px; color: #666; font-size: 14px; }
      </style>
    </head>
    <body>
      <div class="header">
        <img src="https://caphillhall.ca/logo.png" alt="Capitol Hill Hall Logo" style="max-width: 150px; height: auto; margin-bottom: 15px;" />
        <h1>📝 Feedback Received</h1>
        <p>New feedback from a customer</p>
      </div>
      
      <div class="content">
        <div class="section">
          <h3>Customer Information</h3>
          ${feedbackData.name ? `
          <div class="detail-row">
            <span class="detail-label">Name:</span>
            <span>${escapeHtml(feedbackData.name)}</span>
          </div>
          ` : ''}
          ${feedbackData.email ? `
          <div class="detail-row">
            <span class="detail-label">Email:</span>
            <span>${escapeHtml(feedbackData.email)}</span>
          </div>
          ` : ''}
          ${feedbackData.bookingRef ? `
          <div class="detail-row">
            <span class="detail-label">Booking Reference:</span>
            <span>${escapeHtml(feedbackData.bookingRef)}</span>
          </div>
          ` : ''}
          ${!feedbackData.name && !feedbackData.email && !feedbackData.bookingRef ? `
          <div class="detail-row">
            <span class="detail-label">Information:</span>
            <span>No contact information provided</span>
          </div>
          ` : ''}
        </div>

        <div class="section">
          <h3>Ratings (1 = Poor, 5 = Excellent)</h3>
          
          <div class="rating-row">
            <span class="rating-label">Cleanliness:</span>
            <span class="rating-value">${getRatingStars(feedbackData.ratings.cleanliness)} (${feedbackData.ratings.cleanliness}/5)</span>
          </div>
          ${feedbackData.improvements.cleanliness ? `
          <div class="improvement-box">
            <div class="improvement-label">How to improve:</div>
            <div class="improvement-text">${escapeHtml(feedbackData.improvements.cleanliness)}</div>
          </div>
          ` : ''}

          <div class="rating-row">
            <span class="rating-label">Value for Money:</span>
            <span class="rating-value">${getRatingStars(feedbackData.ratings.valueForMoney)} (${feedbackData.ratings.valueForMoney}/5)</span>
          </div>
          ${feedbackData.improvements.valueForMoney ? `
          <div class="improvement-box">
            <div class="improvement-label">How to improve:</div>
            <div class="improvement-text">${escapeHtml(feedbackData.improvements.valueForMoney)}</div>
          </div>
          ` : ''}

          <div class="rating-row">
            <span class="rating-label">Ease of Booking:</span>
            <span class="rating-value">${getRatingStars(feedbackData.ratings.easeOfBooking)} (${feedbackData.ratings.easeOfBooking}/5)</span>
          </div>
          ${feedbackData.improvements.easeOfBooking ? `
          <div class="improvement-box">
            <div class="improvement-label">How to improve:</div>
            <div class="improvement-text">${escapeHtml(feedbackData.improvements.easeOfBooking)}</div>
          </div>
          ` : ''}

          <div class="rating-row">
            <span class="rating-label">Amenities Available:</span>
            <span class="rating-value">${getRatingStars(feedbackData.ratings.amenitiesAvailable)} (${feedbackData.ratings.amenitiesAvailable}/5)</span>
          </div>
          ${feedbackData.improvements.amenitiesAvailable ? `
          <div class="improvement-box">
            <div class="improvement-label">How to improve:</div>
            <div class="improvement-text">${escapeHtml(feedbackData.improvements.amenitiesAvailable)}</div>
          </div>
          ` : ''}

          <div class="rating-row">
            <span class="rating-label">Building Access Code:</span>
            <span class="rating-value">${getRatingStars(feedbackData.ratings.buildingAccessCode)} (${feedbackData.ratings.buildingAccessCode}/5)</span>
          </div>
          ${feedbackData.improvements.buildingAccessCode ? `
          <div class="improvement-box">
            <div class="improvement-label">How to improve:</div>
            <div class="improvement-text">${escapeHtml(feedbackData.improvements.buildingAccessCode)}</div>
          </div>
          ` : ''}

          <div class="rating-row">
            <span class="rating-label">Responsiveness of Staff:</span>
            <span class="rating-value">${getRatingStars(feedbackData.ratings.responsivenessOfStaff)} (${feedbackData.ratings.responsivenessOfStaff}/5)</span>
          </div>
          ${feedbackData.improvements.responsivenessOfStaff ? `
          <div class="improvement-box">
            <div class="improvement-label">How to improve:</div>
            <div class="improvement-text">${escapeHtml(feedbackData.improvements.responsivenessOfStaff)}</div>
          </div>
          ` : ''}

          <div class="rating-row">
            <span class="rating-label">Overall Satisfaction:</span>
            <span class="rating-value">${getRatingStars(feedbackData.ratings.overallSatisfaction)} (${feedbackData.ratings.overallSatisfaction}/5)</span>
          </div>
          ${feedbackData.improvements.overallSatisfaction ? `
          <div class="improvement-box">
            <div class="improvement-label">How to improve:</div>
            <div class="improvement-text">${escapeHtml(feedbackData.improvements.overallSatisfaction)}</div>
          </div>
          ` : ''}
        </div>

        ${feedbackData.generalFeedback ? `
        <div class="section">
          <h3>Additional Comments</h3>
          <div class="general-feedback-box">
            <p style="white-space: pre-wrap; margin: 0;">${escapeHtml(feedbackData.generalFeedback)}</p>
          </div>
        </div>
        ` : ''}

        <div class="footer">
          <p><strong>Capitol Hill Hall</strong><br>
          📧 info@caphillhall.ca | 📞 (604) 500-9505<br>
          🌐 <a href="https://caphillhall.ca">caphillhall.ca</a></p>
          <p><em>Feedback submitted via feedback form</em></p>
        </div>
      </div>
    </body>
    </html>
  `;
}

export async function sendFeedbackThankYouEmail(data: {
  customerEmail: string;
  customerName: string | null;
  averageRating: number;
}) {
  try {
    if (!process.env.RESEND_API_KEY) {
      console.error('RESEND_API_KEY is not configured');
      return { success: false, error: 'Email service not configured' };
    }

    const customerName = data.customerName || 'Valued Customer';
    
    await resend.emails.send({
      from: 'Capitol Hill Hall <info@caphillhall.ca>',
      to: [data.customerEmail],
      subject: 'Thank You for Your Feedback!',
      html: generateFeedbackThankYouEmailHTML(customerName, data.averageRating),
    });

    console.log('Thank you email sent successfully');
    return { success: true };
  } catch (error) {
    console.error('Error sending thank you email:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

function generateFeedbackThankYouEmailHTML(customerName: string, averageRating: number): string {
  // Escape HTML to prevent XSS and ensure proper rendering
  const escapeHtml = (text: string | null): string => {
    if (!text) return '';
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  };

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>Thank You for Your Feedback</title>
      <style>
        body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px; }
        .header { background-color: #2c5aa0; color: white; padding: 20px; text-align: center; border-radius: 8px 8px 0 0; }
        .content { background-color: #f9f9f9; padding: 30px; border-radius: 0 0 8px 8px; }
        .footer { text-align: center; margin-top: 30px; color: #666; font-size: 14px; }
      </style>
    </head>
    <body>
      <div class="header">
        <img src="https://caphillhall.ca/logo.png" alt="Capitol Hill Hall Logo" style="max-width: 150px; height: auto; margin-bottom: 15px;" />
        <h1>🙏 Thank You!</h1>
        <p>We appreciate your feedback</p>
      </div>
      
      <div class="content">
        <h2>Hello ${escapeHtml(customerName)}!</h2>
        <p>Thank you so much for taking the time to share your feedback about your experience at Capitol Hill Hall. Your thoughts and suggestions are incredibly valuable to us and help us improve our services.</p>
        
        <p>We take all feedback seriously and will use your input to continue providing the best possible experience for our customers.</p>
        
        ${averageRating > 4.0 ? `
        <div style="background-color: #e8f5e8; padding: 20px; border-radius: 8px; margin: 20px 0; text-align: center; border: 2px solid #4caf50;">
          <h3 style="margin-top: 0; color: #2e7d32;">⭐ Love Your Experience?</h3>
          <p style="margin: 10px 0;">We're thrilled you enjoyed your time at Capitol Hill Hall! If you have a moment, we'd be honored if you could share your experience with others by leaving us a review on Google.</p>
          <div style="margin: 20px 0;">
            <a href="https://www.google.com/maps/place/Capitol+Hill+Community+Hall/@49.2810398,-122.9866808,17z/data=!3m1!4b1!4m6!3m5!1s0x5486774d455d286f:0xb14757d048b9016b!8m2!3d49.2810398!4d-122.9841069!16s%2Fg%2F11c0m7nq0k?entry=ttu&hl=en" 
               target="_blank" 
               rel="noopener noreferrer"
               style="display: inline-block; background-color: #4285f4; color: white; padding: 12px 24px; text-decoration: none; border-radius: 4px; font-weight: bold; margin: 10px 0;">
              Leave a Google Review
            </a>
          </div>
          <p style="font-size: 14px; color: #666; margin: 10px 0 0 0;">Your review helps us continue serving our community and helps others discover our wonderful venue!</p>
        </div>
        ` : ''}
        
        <p>If you have any additional questions or concerns, please don't hesitate to reach out to us at <strong>info@caphillhall.ca</strong> or call us at <strong>(604) 500-9505</strong>.</p>
        
        <p>We hope to see you again soon!</p>
        
        <p>Best regards,<br>
        <strong>The Capitol Hill Hall Team</strong></p>

        <div class="footer">
          <p><strong>Capitol Hill Hall</strong><br>
          📧 info@caphillhall.ca | 📞 (604) 500-9505<br>
          🌐 <a href="https://caphillhall.ca">caphillhall.ca</a></p>
          <p><em>Your rental helps support local charities in our community!</em></p>
        </div>
      </div>
    </body>
    </html>
  `;
}

// ─── Cancellation Email ──────────────────────────────────────────────────────

export async function sendCancellationEmail(data: {
  customerName: string;
  customerEmail: string;
  bookingRef: string;
  eventDate: string;
  eventType: string;
  refundAmount: number | null;
  cancellationReason?: string | null;
  pendingETransferRefundAmount?: number | null;
  damageDepositReleased?: boolean;
}, options: { idempotencyKey?: string } = {}) {
  try {
    const adminEmail = 'info@caphillhall.ca';

    const { error } = await resend.emails.send({
      from: 'Capitol Hill Hall <info@caphillhall.ca>',
      to: [data.customerEmail, adminEmail],
      subject: `Booking Cancelled – ${data.bookingRef}`,
      html: generateCancellationEmailHTML(data),
    }, options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : undefined);
    if (error) throw new Error(error.message);

    console.log('Cancellation email sent successfully');
    return { success: true };
  } catch (error) {
    console.error('Error sending cancellation email:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

function generateCancellationEmailHTML(data: {
  customerName: string;
  customerEmail: string;
  bookingRef: string;
  eventDate: string;
  eventType: string;
  refundAmount: number | null;
  cancellationReason?: string | null;
  pendingETransferRefundAmount?: number | null;
  damageDepositReleased?: boolean;
}): string {
  const eventDateFormatted = formatCalendarDate(data.eventDate);

  let refundLine: string;
  if (data.refundAmount != null && data.refundAmount > 0) {
    refundLine = `<div class="refund-box">
        <p style="margin: 0; font-size: 16px;">💳 A refund of <strong>$${data.refundAmount.toFixed(2)} CAD</strong> has been issued to your original payment method.</p>
        <p style="margin: 8px 0 0; font-size: 13px; color: #555;">Please allow 5–10 business days for the refund to appear depending on your bank.</p>
       </div>`;
  } else if (data.pendingETransferRefundAmount != null && data.pendingETransferRefundAmount > 0) {
    refundLine = `<div class="refund-box">
        <p style="margin: 0; font-size: 16px;">💸 Your refund of <strong>$${data.pendingETransferRefundAmount.toFixed(2)} CAD</strong> will be sent via <strong>Interac e-Transfer</strong> to <strong>${escapeHtml(data.customerEmail)}</strong>.</p>
        <p style="margin: 8px 0 0; font-size: 13px; color: #555;">Our volunteer treasurer will send this within 2–3 business days. If you prefer a different e-Transfer email, reply to info@caphillhall.ca.</p>
       </div>`;
  } else {
    refundLine = `<div class="refund-box" style="border-left-color: #888; background-color: #f5f5f5;">
        <p style="margin: 0; font-size: 16px; color: #555;">No refund has been issued for this booking.</p>
       </div>`;
  }

  const depositLine = data.damageDepositReleased
    ? `<div class="info-box" style="border-left-color: #2e7d32;">
        <p style="margin: 0;">🔓 Your damage deposit hold has been released.</p>
       </div>`
    : '';

  const reasonLine = data.cancellationReason
    ? `<div class="info-box"><p style="margin: 0;"><strong>Reason:</strong> ${escapeHtml(data.cancellationReason)}</p></div>`
    : '';

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>Booking Cancelled – Capitol Hill Hall</title>
      <style>
        body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px; }
        .header { background-color: #c62828; color: white; padding: 20px; text-align: center; border-radius: 8px 8px 0 0; }
        .content { background-color: #f9f9f9; padding: 30px; border-radius: 0 0 8px 8px; }
        .info-box { background-color: white; padding: 20px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #c62828; }
        .detail-row { display: flex; justify-content: space-between; margin: 10px 0; padding: 8px 0; border-bottom: 1px solid #eee; }
        .detail-label { font-weight: bold; }
        .refund-box { background-color: #e8f5e9; padding: 20px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #2e7d32; }
        .footer { text-align: center; margin-top: 30px; color: #666; font-size: 14px; }
      </style>
    </head>
    <body>
      <div class="header">
        <img src="https://caphillhall.ca/logo.png" alt="Capitol Hill Hall Logo" style="max-width: 150px; height: auto; margin-bottom: 15px;" />
        <h1>❌ Booking Cancelled</h1>
        <p>We're sorry to see you go</p>
      </div>

      <div class="content">
        <h2>Hello ${data.customerName}!</h2>
        <p>Your booking at Capitol Hill Hall has been cancelled. Here are the details:</p>

        <div class="info-box">
          <div class="detail-row">
            <span class="detail-label">Booking Reference</span>
            <span>${data.bookingRef}</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">Event Type</span>
            <span>${data.eventType}</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">Event Date</span>
            <span>${eventDateFormatted}</span>
          </div>
        </div>

        ${reasonLine}
        ${refundLine}
        ${depositLine}

        <p>If you have any questions, please contact us at <strong>info@caphillhall.ca</strong> or <strong>(604) 500-9505</strong>.</p>

        <p>We hope to welcome you back to Capitol Hill Hall in the future.</p>

        <p>Best regards,<br><strong>The Capitol Hill Hall Team</strong></p>

        <div class="footer">
          <p><strong>Capitol Hill Hall</strong><br>
          📧 info@caphillhall.ca | 📞 (604) 500-9505<br>
          🌐 <a href="https://caphillhall.ca">caphillhall.ca</a></p>
          <p><em>Your rental helps support local charities in our community!</em></p>
        </div>
      </div>
    </body>
    </html>
  `;
}

// ─── Admin Alerts ────────────────────────────────────────────────────────────

/** Who gets operational alerts (deposit declines, failed holds, watchdog). */
export const ADMIN_ALERT_RECIPIENTS = [
  'kathy@caphillhall.ca',
  'k3agan@gmail.com',
  'info@caphillhall.ca',
];

export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[<>&"']/g, (c) =>
    ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c] ?? c)
  );
}

/** Two-column label/value table for alert emails. Values are escaped. */
export function alertDetailsTable(rows: Array<[string, unknown]>): string {
  const body = rows
    .map(
      ([label, value]) =>
        `<tr><td style="padding:4px 12px 4px 0;font-weight:bold;vertical-align:top;">${escapeHtml(label)}</td>` +
        `<td style="padding:4px 0;">${escapeHtml(value)}</td></tr>`
    )
    .join('');
  return `<table style="border-collapse:collapse;font-size:14px;">${body}</table>`;
}

/**
 * Send an operational alert to ADMIN_ALERT_RECIPIENTS. `html` is trusted
 * (build it with escapeHtml / alertDetailsTable). Pass an idempotencyKey so a
 * re-run of the same cron on the same day can't send the same alert twice
 * (Resend keeps keys for 24h).
 */
export async function sendAdminAlertEmail(alert: {
  subject: string;
  html: string;
  idempotencyKey?: string;
}): Promise<{ success: boolean; error?: string }> {
  try {
    const { error } = await resend.emails.send(
      {
        from: 'Capitol Hill Hall System <info@caphillhall.ca>',
        to: ADMIN_ALERT_RECIPIENTS,
        subject: alert.subject,
        html: `<div style="font-family: Arial, sans-serif; line-height: 1.5; color: #333;">${alert.html}
          <p style="color:#888;font-size:12px;margin-top:24px;">Automated alert from the Capitol Hill Hall booking system.</p></div>`,
      },
      alert.idempotencyKey ? { idempotencyKey: alert.idempotencyKey } : undefined
    );
    if (error) throw new Error(error.message);
    console.log(`📧 Admin alert sent: ${alert.subject}`);
    return { success: true };
  } catch (error) {
    console.error(`❌ Failed to send admin alert "${alert.subject}":`, error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

// ─── Self-Service Cancellation Verification Code ────────────────────────────

export async function sendSelfCancelVerificationEmail(data: {
  customerName: string;
  customerEmail: string;
  bookingRef: string;
  eventDate: string;
  startTime: string;
  endTime: string;
  code: string;
  refundAmount: number;
  cancellationFee: number;
  refundRail: 'stripe' | 'etransfer' | 'none';
}): Promise<{ success: boolean; error?: string }> {
  try {
    const eventDateFormatted = formatCalendarDate(data.eventDate);
    const startFormatted = formatBookingTime(data.startTime);
    const endFormatted = formatBookingTime(data.endTime);

    let refundNote = 'No refund applies under our cancellation policy.';
    if (data.refundAmount > 0 && data.refundRail === 'stripe') {
      refundNote = `Expected refund: <strong>$${data.refundAmount.toFixed(2)} CAD</strong> back to your original payment method${data.cancellationFee > 0 ? ` (after $${data.cancellationFee.toFixed(2)} CAD cancellation fee)` : ''}.`;
    } else if (data.refundAmount > 0 && data.refundRail === 'etransfer') {
      refundNote = `Expected refund: <strong>$${data.refundAmount.toFixed(2)} CAD</strong> via Interac e-Transfer to ${escapeHtml(data.customerEmail)}${data.cancellationFee > 0 ? ` (after $${data.cancellationFee.toFixed(2)} CAD cancellation fee)` : ''}.`;
    }

    const html = `
      <!DOCTYPE html>
      <html>
      <head><meta charset="utf-8"><title>Cancellation Verification Code – Capitol Hill Hall</title></head>
      <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #2c5aa0; color: white; padding: 20px; text-align: center; border-radius: 8px 8px 0 0;">
          <h1 style="margin: 0; font-size: 22px;">Verification Code to Cancel Booking</h1>
        </div>
        <div style="background-color: #f9f9f9; padding: 28px; border-radius: 0 0 8px 8px;">
          <p>Hello ${escapeHtml(data.customerName)},</p>
          <p>Enter this 6-digit verification code on <strong>caphillhall.ca/my-bookings</strong> to confirm cancelling your booking:</p>
          <div style="background-color: #fff; border: 2px solid #2c5aa0; border-radius: 8px; padding: 18px; text-align: center; margin: 20px 0;">
            <span style="font-size: 32px; font-weight: bold; letter-spacing: 8px; color: #2c5aa0;">${escapeHtml(data.code)}</span>
          </div>
          <p style="font-size: 13px; color: #666; text-align: center;">This code expires in 15 minutes.</p>
          <div style="background-color: #fff; padding: 16px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #c62828;">
            <p style="margin: 4px 0;"><strong>Booking Reference:</strong> ${escapeHtml(data.bookingRef)}</p>
            <p style="margin: 4px 0;"><strong>Date:</strong> ${escapeHtml(eventDateFormatted)}</p>
            <p style="margin: 4px 0;"><strong>Time:</strong> ${escapeHtml(startFormatted)} – ${escapeHtml(endFormatted)}</p>
            <p style="margin: 8px 0 0;">${refundNote}</p>
          </div>
          <p style="font-size: 13px; color: #666;">If you did not request this cancellation, you can safely ignore this email — your booking remains confirmed.</p>
          <p style="font-size: 13px; color: #666;">Questions? Contact us at <strong>info@caphillhall.ca</strong>.</p>
        </div>
      </body>
      </html>
    `;

    const { error } = await resend.emails.send({
      from: 'Capitol Hill Hall <info@caphillhall.ca>',
      to: [data.customerEmail],
      subject: `Your cancellation verification code: ${data.code} (${data.bookingRef})`,
      html,
    });
    if (error) throw new Error(error.message);
    return { success: true };
  } catch (error) {
    console.error('Error sending self-cancel verification email:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

// ─── Self-Service Modify Verification Code ──────────────────────────────────

export async function sendSelfModifyVerificationEmail(data: {
  customerName: string;
  customerEmail: string;
  bookingRef: string;
  oldDate: string;
  oldStartTime: string;
  oldEndTime: string;
  newDate: string;
  newStartTime: string;
  newEndTime: string;
  code: string;
  chargeAmount: number;
  refundAmount: number;
  refundFrozen: boolean;
  refundRail: 'stripe' | 'etransfer' | 'none';
}): Promise<{ success: boolean; error?: string }> {
  try {
    let priceNote = 'No additional payment or refund applies.';
    if (data.chargeAmount > 0) {
      priceNote = `Additional payment due: <strong>$${data.chargeAmount.toFixed(2)} CAD</strong>.`;
    } else if (data.refundAmount > 0 && data.refundRail === 'stripe') {
      priceNote = `Refund to original card: <strong>$${data.refundAmount.toFixed(2)} CAD</strong>.`;
    } else if (data.refundAmount > 0 && data.refundRail === 'etransfer') {
      priceNote = `Refund via Interac e-Transfer to ${escapeHtml(data.customerEmail)}: <strong>$${data.refundAmount.toFixed(2)} CAD</strong>.`;
    } else if (data.refundFrozen) {
      priceNote = 'No refund applies for price reductions within 21 days of the original event date.';
    }

    const html = `
      <!DOCTYPE html>
      <html>
      <head><meta charset="utf-8"><title>Modification Verification Code – Capitol Hill Hall</title></head>
      <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #2c5aa0; color: white; padding: 20px; text-align: center; border-radius: 8px 8px 0 0;">
          <h1 style="margin: 0; font-size: 22px;">Verification Code to Modify Booking</h1>
        </div>
        <div style="background-color: #f9f9f9; padding: 28px; border-radius: 0 0 8px 8px;">
          <p>Hello ${escapeHtml(data.customerName)},</p>
          <p>Enter this 6-digit code on <strong>caphillhall.ca/my-bookings</strong> to confirm updating booking <strong>${escapeHtml(data.bookingRef)}</strong>:</p>
          <div style="background-color: #fff; border: 2px solid #2c5aa0; border-radius: 8px; padding: 18px; text-align: center; margin: 20px 0;">
            <span style="font-size: 32px; font-weight: bold; letter-spacing: 8px; color: #2c5aa0;">${escapeHtml(data.code)}</span>
          </div>
          <p style="font-size: 13px; color: #666; text-align: center;">This code expires in 15 minutes.</p>
          <div style="background-color: #fff; padding: 16px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #2c5aa0;">
            <p style="margin: 4px 0;"><strong>Previous:</strong> ${escapeHtml(formatCalendarDate(data.oldDate))} · ${escapeHtml(formatBookingTime(data.oldStartTime))} – ${escapeHtml(formatBookingTime(data.oldEndTime))} PT</p>
            <p style="margin: 4px 0;"><strong>New:</strong> ${escapeHtml(formatCalendarDate(data.newDate))} · ${escapeHtml(formatBookingTime(data.newStartTime))} – ${escapeHtml(formatBookingTime(data.newEndTime))} PT</p>
            <p style="margin: 8px 0 0;">${priceNote}</p>
          </div>
          <p style="font-size: 13px; color: #666;">If you did not request this change, ignore this email — your booking remains unchanged.</p>
        </div>
      </body>
      </html>
    `;

    const { error } = await resend.emails.send({
      from: 'Capitol Hill Hall <info@caphillhall.ca>',
      to: [data.customerEmail],
      subject: `Your booking modification code: ${data.code} (${data.bookingRef})`,
      html,
    });
    if (error) throw new Error(error.message);
    return { success: true };
  } catch (error) {
    console.error('Error sending self-modify verification email:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

// ─── Booking Modified Confirmation Email ────────────────────────────────────

export async function sendBookingModifiedEmail(data: {
  customerName: string;
  customerEmail: string;
  bookingRef: string;
  newDate: string;
  newStartTime: string;
  newEndTime: string;
  newPrice: number;
  chargedAmount?: number;
  refundedAmount?: number;
  pendingETransferAmount?: number;
}): Promise<{ success: boolean; error?: string }> {
  try {
    let billingNote = '';
    if (data.chargedAmount && data.chargedAmount > 0) {
      billingNote = `<p style="margin: 8px 0 0;">💳 Additional payment charged: <strong>$${data.chargedAmount.toFixed(2)} CAD</strong>.</p>`;
    } else if (data.refundedAmount && data.refundedAmount > 0) {
      billingNote = `<p style="margin: 8px 0 0;">💳 Refund issued to original card: <strong>$${data.refundedAmount.toFixed(2)} CAD</strong> (5–10 business days).</p>`;
    } else if (data.pendingETransferAmount && data.pendingETransferAmount > 0) {
      billingNote = `<p style="margin: 8px 0 0;">💸 Refund of <strong>$${data.pendingETransferAmount.toFixed(2)} CAD</strong> will be sent via Interac e-Transfer to ${escapeHtml(data.customerEmail)} within 2–3 business days.</p>`;
    }

    const html = `
      <!DOCTYPE html>
      <html>
      <head><meta charset="utf-8"><title>Booking Updated – Capitol Hill Hall</title></head>
      <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #2e7d32; color: white; padding: 20px; text-align: center; border-radius: 8px 8px 0 0;">
          <h1 style="margin: 0; font-size: 22px;">✅ Booking Updated</h1>
        </div>
        <div style="background-color: #f9f9f9; padding: 28px; border-radius: 0 0 8px 8px;">
          <p>Hello ${escapeHtml(data.customerName)},</p>
          <p>Your Capitol Hill Hall booking has been updated:</p>
          <div style="background-color: #fff; padding: 16px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #2e7d32;">
            <p style="margin: 4px 0;"><strong>Booking Reference:</strong> ${escapeHtml(data.bookingRef)}</p>
            <p style="margin: 4px 0;"><strong>New Date:</strong> ${escapeHtml(formatCalendarDate(data.newDate))}</p>
            <p style="margin: 4px 0;"><strong>New Time:</strong> ${escapeHtml(formatBookingTime(data.newStartTime))} – ${escapeHtml(formatBookingTime(data.newEndTime))} PT</p>
            <p style="margin: 4px 0;"><strong>Updated Total:</strong> $${data.newPrice.toFixed(2)} CAD</p>
            ${billingNote}
          </div>
          <p>Your calendar slot has been updated, and a fresh door access code will be emailed 1–2 days before your event.</p>
          <p>Manage your booking anytime at <a href="https://caphillhall.ca/my-bookings">caphillhall.ca/my-bookings</a>.</p>
        </div>
      </body>
      </html>
    `;

    const { error } = await resend.emails.send({
      from: 'Capitol Hill Hall <info@caphillhall.ca>',
      to: [data.customerEmail, 'info@caphillhall.ca'],
      subject: `Booking Updated – ${data.bookingRef}`,
      html,
    });
    if (error) throw new Error(error.message);
    return { success: true };
  } catch (error) {
    console.error('Error sending booking modified email:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

// ─── Damage Deposit Declined — 24-Hour Card Update Grace Email ───────────────

export async function sendDepositDeclinedGraceEmail(data: {
  customerName: string;
  customerEmail: string;
  bookingRef: string;
  eventDate: string;
  depositAmount: number;
  updateUrl: string;
}, options: { idempotencyKey?: string } = {}): Promise<{ success: boolean; error?: string }> {
  try {
    const html = `
      <!DOCTYPE html>
      <html>
      <head><meta charset="utf-8"><title>Action Required: Update Card for Damage Deposit – Capitol Hill Hall</title></head>
      <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #ed6c02; color: white; padding: 20px; text-align: center; border-radius: 8px 8px 0 0;">
          <h1 style="margin: 0; font-size: 22px;">⚠️ Action Required Within 24 Hours</h1>
        </div>
        <div style="background-color: #f9f9f9; padding: 28px; border-radius: 0 0 8px 8px;">
          <p>Hello ${escapeHtml(data.customerName)},</p>
          <p>We attempted to place the temporary <strong>$${data.depositAmount.toFixed(2)} CAD</strong> damage deposit hold (not a charge) for your upcoming booking on <strong>${escapeHtml(formatCalendarDate(data.eventDate))}</strong> (ref: <strong>${escapeHtml(data.bookingRef)}</strong>), and your card on file was declined.</p>
          <p><strong>Please update your payment method within 24 hours</strong> so we can place the hold and keep your booking confirmed. If the hold cannot be authorized within 24 hours, our system will automatically cancel the booking with no refund per our rental agreement.</p>
          <div style="text-align: center; margin: 24px 0;">
            <a href="${escapeHtml(data.updateUrl)}" style="background-color: #2c5aa0; color: white; padding: 14px 28px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block;">Update Card &amp; Retry Deposit Hold</a>
          </div>
          <p style="font-size: 13px; color: #666;">This secure link expires in 24 hours. Questions? Email <strong>info@caphillhall.ca</strong>.</p>
        </div>
      </body>
      </html>
    `;

    const { error } = await resend.emails.send(
      {
        from: 'Capitol Hill Hall <info@caphillhall.ca>',
        to: [data.customerEmail],
        subject: `⚠️ Action Required (24h): Update Card for Booking ${data.bookingRef}`,
        html,
      },
      options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : undefined
    );
    if (error) throw new Error(error.message);
    return { success: true };
  } catch (error) {
    console.error('Error sending deposit declined grace email:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}
