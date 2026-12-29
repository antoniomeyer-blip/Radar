import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Radar", template: "%s · Radar" },
  description: "Prospecção multicanal orientada a sinais reais",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR">
      <body className="antialiased">{children}</body>
    </html>
  );
}
