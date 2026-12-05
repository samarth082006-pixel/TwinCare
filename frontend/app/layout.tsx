import type { Metadata } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";
import { Suspense } from "react";
import { AppShell } from "@/components/shell";
import { ToastProvider } from "@/lib/toast";
import { TwinProvider } from "@/lib/twin-context";
import "./globals.css";

const plexSans = IBM_Plex_Sans({ variable: "--font-plex-sans", subsets: ["latin"], weight: ["400", "500", "600"] });
const plexMono = IBM_Plex_Mono({ variable: "--font-plex-mono", subsets: ["latin"], weight: ["400", "500"] });

export const metadata: Metadata = {
  title: { default: "TWINCARE", template: "%s · TWINCARE" },
  description: "Healthcare infrastructure digital twin and resilience research prototype. All data is synthetic.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${plexSans.variable} ${plexMono.variable} antialiased`}>
      <body>
        <TwinProvider>
          <ToastProvider>
            <Suspense>
              <AppShell>{children}</AppShell>
            </Suspense>
          </ToastProvider>
        </TwinProvider>
      </body>
    </html>
  );
}
