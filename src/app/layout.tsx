import type { Metadata, Viewport } from "next";
import ClientRoot from "./ClientRoot";
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import "./globals.css";

export const viewport: Viewport = {
  viewportFit: "cover",
};

export const metadata: Metadata = {
  title: "Pelagic",
  description: "A WebGPU desktop visualization toolkit for exploring and analyzing multidimensional NetCDF and Zarr datasets",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html suppressHydrationWarning lang="en">
      <body className="antialiased">
        <TooltipProvider>
          <ClientRoot>
            {children}
            <Toaster richColors expand={true} position="top-center" duration={5000}/>
          </ClientRoot>
        </TooltipProvider>
      </body>
    </html>
  );
}
