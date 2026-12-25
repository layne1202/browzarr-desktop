"use client";

import { ThemeProvider } from "next-themes";
import { Footer, VersionSelector } from "@/components/ui";
import GithubButton from "@/components/elements/GithubButton";
import MobileUIHider from "@/components/layout/MobileUIHider";
import ThemeSwitch from "@/components/widgets/ThemeSwitch";
import LanguageSwitch from "@/components/widgets/LanguageSwitch";
import { StoreInitializer } from "@/components/layout/StoreInitializer";

export default function ClientRoot({
	children,
}: {
	children: React.ReactNode;
}) {
	return (
		<ThemeProvider
			attribute="data-theme"
			enableSystem
			defaultTheme="system"
			disableTransitionOnChange
		>
			<StoreInitializer />
			<MobileUIHider />
			{/* right menu */}
			<div className="fixed top-2 right-4 z-50 flex items-center gap-2">
				<VersionSelector />
				<LanguageSwitch />
				<GithubButton />
				<ThemeSwitch />
			</div>
			<main className="min-h-screen">{children}</main>
			<Footer />
		</ThemeProvider>
	);
}
