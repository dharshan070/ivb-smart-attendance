---
name: Precision Terminal
colors:
  surface: '#04161b'
  surface-dim: '#04161b'
  surface-bright: '#2a3c41'
  surface-container-lowest: '#001115'
  surface-container-low: '#0b1e23'
  surface-container: '#102227'
  surface-container-high: '#1b2d32'
  surface-container-highest: '#26373d'
  on-surface: '#d2e6ed'
  on-surface-variant: '#bbc9c8'
  inverse-surface: '#d2e6ed'
  inverse-on-surface: '#213338'
  outline: '#869392'
  outline-variant: '#3c4948'
  surface-tint: '#58d9d3'
  primary: '#6feee7'
  on-primary: '#003735'
  primary-container: '#4ed1cb'
  on-primary-container: '#005754'
  inverse-primary: '#006a66'
  secondary: '#fcbb44'
  on-secondary: '#432c00'
  secondary-container: '#bf8607'
  on-secondary-container: '#3a2600'
  tertiary: '#ffcfcd'
  on-tertiary: '#660613'
  tertiary-container: '#ffa7a5'
  on-tertiary-container: '#8e272c'
  error: '#ffb4ab'
  on-error: '#690005'
  error-container: '#93000a'
  on-error-container: '#ffdad6'
  primary-fixed: '#78f6f0'
  primary-fixed-dim: '#58d9d3'
  on-primary-fixed: '#00201f'
  on-primary-fixed-variant: '#00504d'
  secondary-fixed: '#ffdeac'
  secondary-fixed-dim: '#fcbb44'
  on-secondary-fixed: '#281900'
  on-secondary-fixed-variant: '#604100'
  tertiary-fixed: '#ffdad8'
  tertiary-fixed-dim: '#ffb3b1'
  on-tertiary-fixed: '#410007'
  on-tertiary-fixed-variant: '#862026'
  background: '#04161b'
  on-background: '#d2e6ed'
  surface-variant: '#26373d'
typography:
  headline-lg:
    fontFamily: Geist
    fontSize: 32px
    fontWeight: '500'
    lineHeight: 40px
    letterSpacing: -0.02em
  headline-md:
    fontFamily: Geist
    fontSize: 24px
    fontWeight: '500'
    lineHeight: 32px
    letterSpacing: -0.01em
  headline-sm:
    fontFamily: Geist
    fontSize: 20px
    fontWeight: '500'
    lineHeight: 28px
    letterSpacing: -0.01em
  body-lg:
    fontFamily: Geist
    fontSize: 16px
    fontWeight: '400'
    lineHeight: 24px
  body-md:
    fontFamily: Geist
    fontSize: 14px
    fontWeight: '400'
    lineHeight: 20px
  label-caps:
    fontFamily: Geist
    fontSize: 12px
    fontWeight: '600'
    lineHeight: 16px
    letterSpacing: 0.05em
  data-mono:
    fontFamily: Geist
    fontSize: 14px
    fontWeight: '500'
    lineHeight: 20px
rounded:
  sm: 0.25rem
  DEFAULT: 0.5rem
  md: 0.75rem
  lg: 1rem
  xl: 1.5rem
  full: 9999px
spacing:
  base: 4px
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 32px
  container-max: 1280px
  gutter: 16px
---

## Brand & Style
The design system is built on a "Terminal-Modern" aesthetic, tailored for a college environment that values technical precision and high-density information. The personality is disciplined, clinical, and efficient, mirroring the reliability of developer tools while maintaining the approachability of a contemporary SaaS application. 

The visual style leans heavily into **High-Contrast Minimalism** and **Technical Precision**. It avoids decorative flourishes in favor of structural clarity. Key characteristics include:
- **Zero-Shadow Architecture:** Depth is communicated through tonal layering and hairline borders rather than drop shadows.
- **Data-First Hierarchy:** Visual emphasis is reserved for status-driven data points (counting, verified, duration).
- **Atmospheric Depth:** The interface uses a deep, "low-light" foundation to reduce eye strain in lecture hall environments.

## Colors
The palette is centered on a deep-sea slate foundation with high-visibility accents. 

- **Primary Accent (#4ED1CB):** Reserved strictly for active states, verified attendance, and "Counting" indicators. 
- **Status Indicators:** Use Amber (#F2B23C) for paused sessions, Coral (#FF7B7B) for attendance warnings/absences, and Slate (#93A9BC) for neutral breaks (e.g., Lunch).
- **Surfaces:** Utilize the Raised/Hover state (#0D2B33) to provide subtle interactive feedback without breaking the flat visual language.

## Typography
The system uses **Geist** for its clean, geometric, and developer-centric feel. 

- **Numerical Precision:** All roll numbers, timestamps, and percentages must utilize `font-feature-settings: 'tnum' on, 'lnum' on` to ensure tabular alignment in lists and dashboards.
- **Headings:** Set in Medium weight with tight letter spacing for a compact, authoritative look.
- **Labels:** Muted labels use #8BAFAE and are often rendered in uppercase for structural categorization.

## Layout & Spacing
The layout follows a strict **4px grid system** to maintain mathematical harmony.

- **Grid Model:** Use a 12-column fluid grid for desktop with 24px margins. On mobile, transition to a single-column stack with 16px horizontal safe areas.
- **Vertical Rhythm:** Maintain a "roomy" vertical flow by favoring 24px or 32px gaps between major sections to prevent data density from feeling overwhelming.
- **Consistency:** Use 16px (md) for internal card padding and 8px (sm) for nested element grouping.

## Elevation & Depth
Depth is strictly flat and non-skeuomorphic. 

- **Hairline Borders:** Distinguish elements using 1px solid borders (#163C45). 
- **Tonal Layers:** The background (#03151A) serves as the base, with panels/cards (#08222A) sitting "on top." Hovering an interactive element shifts its background to #0D2B33.
- **Radial Glow:** A single, soft radial gradient (Primary Accent color at 10-15% opacity) may be placed behind the main attendance progress ring or primary data visualization to create a focused focal point. No shadows or blurs should be applied to the elements themselves.

## Shapes
The shape language combines technical structure with modern softness.

- **Cards/Panels:** 12px radius for a distinct, containerized look.
- **Buttons/Inputs:** 10px radius to differentiate interactive components from structural containers.
- **Status Pills:** Fully rounded (pill-shaped) for tags, chips, and secondary status indicators to contrast against the more geometric layout.

## Components
- **Buttons:** Solid #4ED1CB backgrounds for primary actions with #03151A text. Secondary buttons use a 1px #163C45 border and Primary Text. Use #7FE3DE for primary hover states.
- **Inputs:** Darker background (#03151A) with a 1px border (#163C45). Focus state triggers a 1px border shift to the Primary Accent color.
- **Attendance Cards:** Use the 12px radius. The header of the card should use a #0D2B33 background to separate it from the card body.
- **Status Chips:** Use the pill shape. Backgrounds should be low-opacity versions of the status colors (Amber, Coral, Teal) with high-contrast text.
- **Lists:** Rows should be separated by 1px hairline borders (#163C45). Use tabular numerals for roll numbers and timestamps to ensure perfect vertical alignment across rows.
- **Progress Indicators:** Use thin stroke weights (2px or 3px) for circular progress to maintain the "precision instrument" aesthetic.