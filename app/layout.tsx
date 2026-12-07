import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Watermark · event-time payments pipeline",
  description:
    "Streaming data pipeline demo: watermarks and late data, idempotent dedup, schema-evolving quality gates, and PII residency across AWS regions. Runs live in the browser.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
