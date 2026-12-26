"use client";
import React, { useRef, useState } from "react";
import {
	ExportImageSettings,
	PlotLineButton,
	QuickTip,
	useCSSVariable,
	Button,
} from "@/components/ui";
import "../css/Navbar.css";
import { RotateCcw, Activity } from "lucide-react";
import { RiCloseLargeLine, RiMenu2Line } from "react-icons/ri";
import { useShallow } from "zustand/shallow";
import { cn } from "@/lib/utils";
import { useGlobalStore } from "@/stores/GlobalStore";
import { usePlotStore } from "@/stores/PlotStore";
import { Orthographic, Perspective } from "@/components/widgets/Icons";
import { BsLayersHalf } from "react-icons/bs";
import { useT } from "@/lib/i18n";
import { performFullReset, prepareCleanToolMode } from "@/lib/resetState";
import { showToast } from "@/lib/toast";

/**
 * Minimalist left floating toolbar — keeps only the 6 core plot controls on screen.
 * Secondary tools (Array Grid, Split Compare, Diff, Vector Overlay, Python Export,
 * Metadata, Command Palette) live in the top desktop menu bar under "工具(T)" and Ctrl+K.
 */
const Navbar = React.memo(function Navbar() {
	const { t } = useT();
	const zh = t.plot === "绘图";
	const { isFlat, plotOn } = useGlobalStore(
		useShallow((state) => ({
			isFlat: state.isFlat,
			plotOn: state.plotOn,
		}))
	);

	const {
		useOrtho,
		plotType,
		showCrossSection,
		crossSectionAxis,
		showOceanPanel,
		setUseOrtho,
		setPlotType,
		setShowCrossSection,
		selectCrossSectionAxis,
		closeCrossSection,
		setShowOceanPanel,
	} = usePlotStore(
		useShallow((state) => ({
			useOrtho: state.useOrtho,
			plotType: state.plotType,
			showCrossSection: state.showCrossSection,
			crossSectionAxis: state.crossSectionAxis,
			showOceanPanel: state.showOceanPanel,
			setUseOrtho: state.setUseOrtho,
			setPlotType: state.setPlotType,
			setShowCrossSection: state.setShowCrossSection,
			selectCrossSectionAxis: state.selectCrossSectionAxis,
			closeCrossSection: state.closeCrossSection,
			setShowOceanPanel: state.setShowOceanPanel,
		}))
	);

	const [isOpen, setIsOpen] = useState<boolean>(true);
	const navRef = useRef<HTMLElement | null>(null);
	const iconCol = useCSSVariable("--text-plot");

	return (
		<nav className="navbar" ref={navRef}>
			<QuickTip message={isOpen ? t.closeNav : t.openNav}>
				{plotOn && (
					<Button
						variant="ghost"
						size="icon"
						className="navbar-trigger size-9"
						aria-expanded={isOpen}
						onClick={() => setIsOpen((prev) => !prev)}
					>
						{isOpen ? (
							<RiCloseLargeLine className="size-4" />
						) : (
							<RiMenu2Line className="size-5" />
						)}
					</Button>
				)}
			</QuickTip>
			<div className={cn("navbar-content", isOpen ? "open" : "closed")}>
				<div className="navbar-left">
					<QuickTip message={`${t.resetCamera} (R)`}>
						<Button
							variant="ghost"
							size="icon"
							className="size-10 cursor-pointer"
							tabIndex={0}
							aria-label={t.resetCamera}
							title={`${t.resetCamera} (R)`}
							onClick={() => {
								performFullReset();
								showToast(t.plot === "绘图" ? "已重置视图与状态" : "View & state reset", "info");
							}}
						>
							<RotateCcw className="size-5" />
						</Button>
					</QuickTip>
					{plotType !== "sphere" && (
						<Button
							variant="ghost"
							size="icon"
							className="size-10 cursor-pointer"
							onClick={() => setUseOrtho(!useOrtho)}
						>
							<QuickTip message={useOrtho ? t.switchToPerspective : t.switchToOrtho}>
								<div>
									{useOrtho ? (
										<Orthographic color={iconCol} className="size-7" />
									) : (
										<Perspective color={iconCol} className="size-7" />
									)}
								</div>
							</QuickTip>
						</Button>
					)}
					<PlotLineButton />
					{plotOn && <span className="w-6 h-px bg-border/60 my-0.5" />}
					{!isFlat && plotOn && (
						<QuickTip message={zh ? "截面图" : "Cross-Section"}>
							<Button
								variant="ghost"
								size="icon"
								className={cn(
									"size-10 cursor-pointer rounded-xl transition-all",
									showCrossSection && "bg-sky-500/15 ring-1 ring-sky-400/35"
								)}
								onClick={() => {
									const next = !showCrossSection;
									if (next) {
										prepareCleanToolMode("section");
										if (plotType !== "volume") {
											setPlotType("volume");
											setUseOrtho(false);
										}
										selectCrossSectionAxis(
											crossSectionAxis === "transect" ? "y" : crossSectionAxis
										);
										setShowCrossSection(true);
									} else {
										closeCrossSection();
									}
								}}
							>
								<BsLayersHalf
									className="size-5"
									style={{ color: showCrossSection ? "#38bdf8" : "var(--text-plot)" }}
								/>
							</Button>
						</QuickTip>
					)}
					{plotOn && (
						<QuickTip message={zh ? "分析" : "Analytics"}>
							<Button
								variant="ghost"
								size="icon"
								className={cn(
									"size-10 cursor-pointer rounded-xl transition-all",
									showOceanPanel && "bg-sky-500/15 ring-1 ring-sky-400/35"
								)}
								onClick={() => {
									const next = !showOceanPanel;
									if (next) prepareCleanToolMode("ocean");
									setShowOceanPanel(next);
								}}
							>
								<Activity
									className="size-5"
									style={{ color: showOceanPanel ? "#38bdf8" : "var(--text-plot)" }}
								/>
							</Button>
						</QuickTip>
					)}
					{plotOn && <span className="w-6 h-px bg-border/60 my-0.5" />}
					<ExportImageSettings />
				</div>
			</div>
		</nav>
	);
});

export default Navbar;
