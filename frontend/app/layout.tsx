import type { Metadata } from "next";
import { Archivo } from "next/font/google";
import { Suspense } from "react";
import { AppShell } from "@/components/shell";
import { ToastProvider } from "@/lib/toast";
import { TwinProvider } from "@/lib/twin-context";
import { ViewModeProvider } from "@/lib/view-mode";
import "./globals.css";

// One family at several widths: normal for reading, condensed for figures and display type.
const archivo = Archivo({ variable: "--font-archivo", subsets: ["latin"], axes: ["wdth"] });

export const metadata: Metadata = {
  title: { default: "TWINCARE", template: "%s · TWINCARE" },
  description: "Healthcare infrastructure digital twin and resilience research prototype. All data is synthetic.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${archivo.variable} antialiased`}>
      <body>
        <TwinProvider>
          <ViewModeProvider>
            <ToastProvider>
              <Suspense>
                <AppShell>{children}</AppShell>
              </Suspense>
            </ToastProvider>
          </ViewModeProvider>
        </TwinProvider>
      </body>
    </html>
  );
}
