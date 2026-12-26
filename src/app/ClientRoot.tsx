"use client";

import { ThemeProvider } from "next-themes";
import { Footer } from "@/components/ui";
import MobileUIHider from "@/components/layout/MobileUIHider";
import ThemeSwitch from "@/components/widgets/ThemeSwitch";
import LanguageSwitch from "@/components/widgets/LanguageSwitch";
import { StoreInitializer } from "@/components/layout/StoreInitializer";
import { ErrorBoundary } from "@/components/elements/ErrorBoundary";
import { FeedbackModal } from "@/components/elements/FeedbackModal";
import { ShortcutsModal } from "@/components/elements/ShortcutsModal";
import { MultiFilePreviewModal } from "@/components/elements/MultiFilePreviewModal";
import { UpdateModal } from "@/components/elements/UpdateModal";
import { AboutModal } from "@/components/elements/AboutModal";
import { ProfileViewer } from "@/components/elements/ProfileViewer";
import { PelagicToast } from "@/components/widgets/PelagicToast";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";

export default function ClientRoot({
	children,
}: {
	children: React.ReactNode;
}) {
	useKeyboardShortcuts();
	return (
		<ThemeProvider
			attribute="data-theme"
			enableSystem={false}
			defaultTheme="dark"
			disableTransitionOnChange
		>
			<StoreInitializer />
			<MobileUIHider />
			<FeedbackModal />
			<ShortcutsModal />
			<MultiFilePreviewModal />
			<UpdateModal />
			<AboutModal />
			<ProfileViewer />
			<PelagicToast />
			{/* right menu: minimalist language + theme pill */}
			<div className="fixed top-2.5 right-3.5 z-50 flex items-center gap-0.5 rounded-full border border-border/60 bg-popover/75 backdrop-blur-xl px-1.5 py-0.5 shadow-sm transition-colors">
				<LanguageSwitch />
				<span className="h-3.5 w-px bg-border/60 mx-0.5" aria-hidden="true" />
				<ThemeSwitch />
			</div>
			<ErrorBoundary>
				<main className="min-h-screen">{children}</main>
			</ErrorBoundary>
			<Footer />
		</ThemeProvider>
	);
}
