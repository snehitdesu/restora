import type { Metadata } from "next";
import { GuestBookScreen } from "@/features/guest/components/GuestBookScreen";

export const metadata: Metadata = { title: "Request a table", robots: { index: false, follow: false } };

// Table-booking request for the restaurant behind the QR code (data comes from the layout's token).
export default function GuestBookPage() {
  return <GuestBookScreen />;
}
