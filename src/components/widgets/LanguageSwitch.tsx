"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button-enhanced";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@/components/ui/tooltip";
import { useLanguageStore, useT } from "@/lib/i18n";

const LanguageSwitch = () => {
	const [mounted, setMounted] = useState(false);
	const hydrate = useLanguageStore((s) => s.hydrate);
	const toggleLanguage = useLanguageStore((s) => s.toggleLanguage);
	const { t } = useT();

	useEffect(() => {
		hydrate();
		setMounted(true);
	}, [hydrate]);

	if (!mounted) return null;

	return (
		<Tooltip delayDuration={400}>
			<TooltipTrigger asChild>
				<Button
					variant="ghost"
					size="sm"
					className="cursor-pointer font-semibold px-2 h-8 text-xs tracking-wide"
					onClick={toggleLanguage}
					aria-label={t.switchLangTooltip}
				>
					{t.langButton}
				</Button>
			</TooltipTrigger>
			<TooltipContent side="bottom" align="start">
				<span>{t.switchLangTooltip}</span>
			</TooltipContent>
		</Tooltip>
	);
};

export default LanguageSwitch;
