import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Inter } from "next/font/google";

import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
  display: "swap",
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  display: "swap",
});

// Deep Space Precision pairs Geist headings with Inter body copy on staff surfaces.
const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
});


export const metadata: Metadata = {
  title: "IVB Smart Attendance",
  description: "Guest lecture attendance, earned as verified time.",
  // The whole product is a dark, high-contrast surface meant to be readable on a cheap
  // Android phone in a bright lecture hall. There is no light theme to fall back to.
  other: { "color-scheme": "dark" },
};

export const viewport: Viewport = {
  themeColor: "#03151a",
  width: "device-width",
  initialScale: 1,
  // Students read a progress bar on a phone; never trap them at one zoom level.
  maximumScale: 5,
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} ${inter.variable} h-full antialiased`}
    >
      <head>
        {/*
          Material Symbols — the icon set the supplied designs are drawn with, and the only
          icon source in the product (the design system forbids emoji and stock imagery).

          It is loaded from Google's CDN rather than through next/font because next/font's
          Google Fonts dataset does not include the icon families; there is no
          Material_Symbols_Outlined entry to import.

          `display=block` is deliberate and is why the two lint rules below are silenced.
          With `swap`, every icon renders its LIGATURE TEXT first — a lecture-hall screen
          full of the literal words "dashboard", "logout", "timer" — until the font
          arrives. `block` shows nothing instead, which is the correct trade for an icon
          font and the wrong one for body copy. The second rule targets the pages router's
          _document and does not apply to an App Router root layout.
        */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        {/* eslint-disable-next-line @next/next/google-font-display, @next/next/no-page-custom-font */}
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200&display=block"
        />
      </head>
      <body className="bg-background text-on-background min-h-full">{children}</body>
    </html>
  );
}
