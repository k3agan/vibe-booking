import React from 'react';

// Define the structure for a feature/amenity
interface Feature {
  icon?: React.ElementType;
  primary: string;
  secondary: string;
}

// Define structure for key rules/policies
interface PolicyInfo {
  title: string;
  details: string;
}

// Define the main structure for hall information
interface HallInfo {
  name: string;
  address: {
    street: string;
    city: string;
    province: string;
    postalCode: string;
  };
  email: string;
  phone: string;
  description: string;
  maxCapacity: number;
  features: Feature[];
  keyPolicies: PolicyInfo[];
}

export const hallInfo: HallInfo = {
  name: "Capitol Hill Hall",
  address: {
    street: "361 Howard Avenue",
    city: "Burnaby",
    province: "B.C.",
    postalCode: "V5B 3P7",
  },
  email: "info@caphillhall.ca",
  phone: "604-500-9505",
  description:
    "Capitol Hill Hall is a bright, high-ceilinged community space ideal for family celebrations, classes, meetings, and dances. All bookings end by 10:00 PM and are managed online, with automated keyless door codes and gigabit fiber WiFi. Open hall viewings take place on the first Thursday of every month from 5:00 PM to 7:00 PM (no private tours).",
  maxCapacity: 140,
  features: [
    { primary: "Capacity", secondary: "Maximum 140 persons (Fire Department Regulations); comfortably seats 60–70 for dining/presentations" },
    { primary: "Building Size", secondary: "3,042 square feet (282.7 square meters)" },
    { primary: "Total Lot Area", secondary: "1,608 square meters (building, parking lot, and park)" },
    { primary: "Free Parking", secondary: "25 free on-site parking spaces plus residential street parking" },
    { primary: "Bathrooms", secondary: "5 washrooms available on premises" },
    {
      primary: "Furniture",
      secondary:
        "28 rectangular tables (72\" x 30\"), 19 round tables (60\"), and 150 folding chairs included. Renters set up, take down, and stack furniture (hall furniture cannot be borrowed off-site).",
    },
    {
      primary: "Kitchen Facilities",
      secondary:
        "Oven, fridge, sink, and dishwasher for re-heating only (no food preparation, no freezer). Plates, utensils, cookware, and glassware are NOT provided — please bring your own. Outside catering is welcome.",
    },
    {
      primary: "AV Equipment",
      secondary:
        "4K 120\" wall projector with Apple TV / AirPlay (controlled via wall iPad kiosk). No sound system or microphones are provided — bring your own speaker, laptop, HDMI cables, and adapters.",
    },
    { primary: "Free WiFi", secondary: "High-speed gigabit fiber WiFi (credentials sent in your event reminder email)" },
    { primary: "Accessibility", secondary: "Ramps and accessible facilities available; open viewings 1st Thursday of each month, 5:00–7:00 PM" },
  ],
  keyPolicies: [
    {
      title: "Event Hours",
      details:
        "All bookings must end by 10:00 PM (including cleanup). No early entry — please include setup and takedown time in your booked window.",
    },
    {
      title: "Cancellations & Modifications",
      details:
        "Manage, reschedule, or cancel directly online at caphillhall.ca/my-bookings. 21+ days notice: full refund. Under 21 days: 50% cancellation fee (max $450). Modification refunds are also frozen within 21 days of your original event.",
    },
    {
      title: "Damage Deposit Hold",
      details:
        "A temporary authorization hold (not a charge) is placed on your card up to 3 days before your event. If the hold declines, you have 24 hours to update your card online before the booking is cancelled with no refund. Deposits may be retained if there is damage, overstay, or cleanup required.",
    },
    {
      title: "Decorations",
      details:
        "No confetti, rice, glitter, beads, gum, or nails/tacks/duct tape on surfaces. Painter's tape is allowed only if fully removed without damage.",
    },
    {
      title: "Alcohol & Food",
      details:
        "Alcohol requires a BC Special Event Permit (displayed on site) and Serving It Right certification. Under BC SEP rules, all alcohol must be purchased under the permit — guests may not BYOB. Food Safe is only required if the event is open to the public.",
    },
    {
      title: "Insurance",
      details:
        "Renters must carry $1M liability insurance (no property coverage required). Duuo Event Insurance is recommended.",
    },
    {
      title: "Music & Noise",
      details:
        "All music must stop by your booked end time (10:00 PM latest) and comply with Burnaby Noise Bylaw.",
    },
    {
      title: "Cleanup",
      details:
        "Spot clean spills, remove all decorations/food/items you brought, stack tables and chairs, and take out garbage/recycling per the close-out checklist. Cleaning contractors handle regular sweeping and mopping twice a week.",
    },
    {
      title: "Smoking",
      details: "Only permitted outside the fire door; butts must be disposed of properly.",
    },
  ],
};
