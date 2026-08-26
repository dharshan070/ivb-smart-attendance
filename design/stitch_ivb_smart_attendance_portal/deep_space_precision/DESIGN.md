---
name: Deep Space Precision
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
  secondary: '#aecbd6'
  on-secondary: '#18343c'
  secondary-container: '#314d56'
  on-secondary-container: '#a0bdc7'
  tertiary: '#bae0eb'
  on-tertiary: '#0d353e'
  tertiary-container: '#9fc4cf'
  on-tertiary-container: '#2e525b'
  error: '#ffb4ab'
  on-error: '#690005'
  error-container: '#93000a'
  on-error-container: '#ffdad6'
  primary-fixed: '#78f6f0'
  primary-fixed-dim: '#58d9d3'
  on-primary-fixed: '#00201f'
  on-primary-fixed-variant: '#00504d'
  secondary-fixed: '#cae7f2'
  secondary-fixed-dim: '#aecbd6'
  on-secondary-fixed: '#001f27'
  on-secondary-fixed-variant: '#2f4b53'
  tertiary-fixed: '#c3e9f4'
  tertiary-fixed-dim: '#a7cdd8'
  on-tertiary-fixed: '#001f26'
  on-tertiary-fixed-variant: '#274c55'
  background: '#04161b'
  on-background: '#d2e6ed'
  surface-variant: '#26373d'
typography:
  headline-lg:
    fontFamily: Geist
    fontSize: 24px
    fontWeight: '500'
    lineHeight: 32px
    letterSpacing: -0.02em
  headline-md:
    fontFamily: Geist
    fontSize: 20px
    fontWeight: '500'
    lineHeight: 28px
    letterSpacing: -0.01em
  body-lg:
    fontFamily: Inter
    fontSize: 16px
    fontWeight: '400'
    lineHeight: 24px
    letterSpacing: '0'
  body-md:
    fontFamily: Inter
    fontSize: 14px
    fontWeight: '400'
    lineHeight: 20px
    letterSpacing: '0'
  label-caps:
    fontFamily: Geist
    fontSize: 11px
    fontWeight: '600'
    lineHeight: 16px
    letterSpacing: 0.05em
  data-mono:
    fontFamily: Geist Mono
    fontSize: 14px
    fontWeight: '400'
    lineHeight: 20px
  headline-lg-mobile:
    fontFamily: Geist
    fontSize: 20px
    fontWeight: '500'
    lineHeight: 28px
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
  gutter: 16px
  margin: 24px
---

## Brand & Style

The design system is engineered for high-stakes monitoring and administrative efficiency. It adopts a **Developer-Tool Aesthetic**, prioritizing density, technical accuracy, and a "confident and quiet" demeanor. This is a system that recedes to let data speak, using high-contrast accents only to signal status changes or critical verification.

The visual language is rooted in **Minimalism** with a **Technical** edge. It avoids all decorative flourishes—no shadows, no gradients, and no glassmorphism. Instead, it relies on a strict 4px grid, 1px hairlines, and precise typography to create a sense of professional-grade reliability. The emotional response is one of total control and clarity, even in low-light environments like lecture halls or security hubs.

## Colors

The palette is anchored in a deep teal-black (`#03151A`) to ensure maximum legibility and reduced eye strain during extended use. 

- **Structural Colors:** All panels and cards utilize `#08222A` with a subtle `#163C45` hairline border. This creates separation without the need for elevation shadows.
- **Action & Verification:** The primary accent (`#4ED1CB`) is reserved for successful states and "verified" status. Its hover state (`#7FE3DE`) provides a subtle "glow" effect through color brightness rather than blur.
- **Functional Semantics:** Specific hex codes are assigned to attendance states: Yellow (`#F2B23C`) for paused sessions, Blue-Grey (`#93A9BC`) for breaks, and Red (`#FF7B7B`) for absences. 
- **Typography Contrast:** Text follows a strict hierarchy of luminance, ensuring even the "Muted" labels remain WCAG AA compliant against the dark background.

## Typography

The system uses a pairing of **Geist** for structural headings and **Inter** for body text. 

- **Precision Data:** Any element involving times, percentages, durations, or ID numbers must use **Tabular Lining Numerals** (`tnum`, `lnum`). This ensures that columns of numbers align perfectly for rapid scanning.
- **Heading Style:** Headings should remain "Medium" (500) weight. Never use Bold or Black weights. Use tight negative kerning (`-0.01em` to `-0.02em`) on headlines to maintain the compact, technical feel.
- **Labels:** Small labels and "Muted" metadata should use uppercase with slight letter-spacing to improve legibility at small scales (11px).

## Layout & Spacing

This design system uses a strict **4px grid rhythm**. All margins, paddings, and component heights must be multiples of 4.

- **Grid Model:** A **Fluid Grid** approach is used for dashboard layouts, typically employing a 12-column structure on desktop. 
- **Density:** The layout favors high information density. Gutters are kept at a tight 16px to minimize eye travel between related data points.
- **Breakpoints:**
  - **Desktop (1440px+):** 12 columns, 24px margins.
  - **Tablet (768px - 1439px):** 6 columns, 16px margins. Content reflows into single-column stacks for data tables.
  - **Mobile (<767px):** 4 columns, 12px margins. Horizontal scrolling is permitted for wide data tables to maintain tabular integrity.

## Elevation & Depth

Depth is communicated exclusively through **Tonal Layering** and **Hairline Borders**. 

- **Level 0 (Background):** `#03151A`. The base canvas.
- **Level 1 (Panels/Cards):** `#08222A` with a `1px` solid border of `#163C45`. This is the primary container for content.
- **Level 2 (Hover/Active):** `#0D2B33`. Used for interactive states or nested sub-sections.
- **Interaction Rules:** No drop shadows are permitted. Visual lift is achieved by shifting the background color of the element to a lighter hex in the palette. Borders may brighten to the primary accent color (`#4ED1CB`) to indicate focus or selection.

## Shapes

The shape language balances modern approachability with technical rigor. 

- **Containers:** Large cards and main panels use a **12px radius**.
- **Interactive Elements:** Buttons and input fields use a slightly tighter **10px radius** to feel more precise.
- **Status Indicators:** "Pills" (status badges) are **fully rounded** (pill-shaped) to distinguish them from structural or interactive elements.
- **Borders:** Always use a **1px hairline**. Never use thick or double borders.

## Components

- **Logo:** The 'IVB' mark must be uppercase in `#4ED1CB`. It features a distinct horizontal cut through the center of the letterforms, creating a "scanned" or "digital" aesthetic.
- **Buttons:** Solid buttons use `#4ED1CB` background with `#03151A` text. Ghost buttons use `#163C45` borders with `#E6F5F4` text.
- **Status Pills:** Compact badges with a background color at 15% opacity of the status color, and a solid 1px border and text of the full status color.
- **Data Tables:** Row-based layouts with `#163C45` dividers (1px). Hovering over a row changes its background to `#0D2B33`.
- **Input Fields:** Background `#08222A`, Border `#163C45`, Text `#E6F5F4`. On focus, the border changes to `#4ED1CB`.
- **Attendance Cards:** Should feature a "primary text" header, a "data-mono" timestamp/count, and a status pill in the top right.
- **Restrictions:** 
  - No stock photography; use data visualizations or monochromatic icons.
  - No gradients; all fills must be flat.
  - No emoji; use the custom-defined icon set in the primary or secondary text color.