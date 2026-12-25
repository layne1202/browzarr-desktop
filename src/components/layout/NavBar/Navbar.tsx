"use client";
import React from "react";
import {
	ExportImageSettings,
	PlotLineButton,
	QuickTip,
	useCSSVariable,
} from "@/components/ui";
import "../css/Navbar.css";
import { useRef, useState } from "react";
import { RotateCcw, Info, GitCompareArrows, Activity, Table2, Columns2, FileCode2, Wind, Command } from "lucide-react";
import { RiCloseLargeLine, RiMenu2Line } from "react-icons/ri";
import { useShallow } from "zustand/shallow";
import { Button, AxisBars } from "@/components/ui";
import { cn } from "@/lib/utils";
import { useGlobalStore } from '@/stores/GlobalStore';
import { usePlotStore } from '@/stores/PlotStore';
import { ParameterExport } from "./ParameterExport";
import { Orthographic, Perspective } from "@/components/widgets/Icons";
import PerformanceMode from "./PerformanceMode";
import { BsLayersHalf } from "react-icons/bs";
import { useT } from "@/lib/i18n";
import { performFullReset } from "@/lib/resetState";

const Navbar = React.memo(function Navbar() {
	const { t } = useT();
	const { isFlat, plotOn } = useGlobalStore(
		useShallow((state) => ({
			isFlat: state.isFlat,
			plotOn: state.plotOn,
		})),
	);

	const { resetCamera, useOrtho, plotType, showCrossSection, crossSectionAxis, showOceanPanel, showVectorOverlay, setResetCamera, setUseOrtho, setPlotType, setShowCrossSection, selectCrossSectionAxis, closeCrossSection, setShowMetaModal, setShowDiffModal, setShowOceanPanel, setShowArrayGrid, setShowSplitCompare, setShowPythonExportModal, setShowVectorOverlay, setShowCommandPalette } = usePlotStore(
		useShallow(state => ({
			resetCamera: state.resetCamera,
			useOrtho: state.useOrtho,
			plotType: state.plotType,
			showCrossSection: state.showCrossSection,
			crossSectionAxis: state.crossSectionAxis,
			showOceanPanel: state.showOceanPanel,
			showVectorOverlay: state.showVectorOverlay,
			setResetCamera: state.setResetCamera,
			setUseOrtho: state.setUseOrtho,
			setPlotType: state.setPlotType,
			setShowCrossSection: state.setShowCrossSection,
			selectCrossSectionAxis: state.selectCrossSectionAxis,
			closeCrossSection: state.closeCrossSection,
			setShowMetaModal: state.setShowMetaModal,
			setShowDiffModal: state.setShowDiffModal,
			setShowOceanPanel: state.setShowOceanPanel,
			setShowArrayGrid: state.setShowArrayGrid,
			setShowSplitCompare: state.setShowSplitCompare,
			setShowPythonExportModal: state.setShowPythonExportModal,
			setShowVectorOverlay: state.setShowVectorOverlay,
			setShowCommandPalette: state.setShowCommandPalette,
		})),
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
						className="navbar-trigger size-10"
						aria-expanded={isOpen}
						onClick={() => setIsOpen((prev) => !prev)}
					>
						{isOpen ? (
							<RiCloseLargeLine className="size-4" />
						) : (
							<RiMenu2Line className="size-6" />
						)}
					</Button>
				)}
			</QuickTip>
			<div className={cn("navbar-content", isOpen ? "open" : "closed")}>
				{/* <LogoDrawer /> */}
				<div className="navbar-left">
						<QuickTip message={`${t.resetCamera} (R)`}>
							<Button
								variant="ghost"
								size="icon"
								className="size-10 cursor-pointer"
								tabIndex={0}
								onClick={() => performFullReset()}
							>
								<RotateCcw className="size-6" />
							</Button>
						</QuickTip>
					<Button
						variant="ghost"
						size="icon"
						className="cursor-pointer"
						onClick={() => setUseOrtho(!useOrtho)}
					>
					<QuickTip message={useOrtho ? t.switchToPerspective : t.switchToOrtho}>
						<div>
							{useOrtho ? (
								<Orthographic
									color={iconCol}
									className="size-8"
								/>
							) : (
								<Perspective
									color={iconCol}
									className="size-8"
								/>
							)}
						</div>
					</QuickTip>
					</Button>
					<PlotLineButton />
					{!isFlat && plotOn && (
						<QuickTip message={t.plot === '绘图' ? '经/纬深度截面图（2D + 3D 联动）' : '2D/3D Depth Cross-Section'}>
							<Button
								variant="ghost"
								size="icon"
								className="size-10 cursor-pointer"
								onClick={() => {
									const next = !showCrossSection;
									if (next) {
										if (plotType === 'flat') {
											setPlotType('volume');
											setUseOrtho(false);
										}
										if (plotType !== 'sphere') {
											selectCrossSectionAxis(crossSectionAxis === 'transect' ? 'y' : crossSectionAxis);
										}
										setShowCrossSection(true);
									} else {
										closeCrossSection();
									}
								}}
							>
								<BsLayersHalf
									className="size-6"
									style={{ color: showCrossSection ? "#38bdf8" : "var(--text-plot)" }}
								/>
							</Button>
						</QuickTip>
					)}
					{plotOn && (
						<>
							<QuickTip message={t.plot === '绘图' ? '海洋科研分析（海盆分区 / 气候态 / 质检直方图）' : 'Ocean Analytics (Basins / Climatology / QC)'}>
								<Button
									variant="ghost"
									size="icon"
									className="size-10 cursor-pointer"
									onClick={() => setShowOceanPanel(!showOceanPanel)}
								>
									<Activity
										className="size-5"
										style={{ color: showOceanPanel ? "#38bdf8" : "var(--text-plot)" }}
									/>
								</Button>
							</QuickTip>
							<QuickTip message={t.plot === '绘图' ? '元数据与统计信息' : 'Dataset Metadata & Stats'}>
								<Button
									variant="ghost"
									size="icon"
									className="size-10 cursor-pointer"
									onClick={() => setShowMetaModal(true)}
								>
									<Info className="size-5" />
								</Button>
							</QuickTip>
							<QuickTip message={t.plot === '绘图' ? '双文件对比 (A − B)' : 'Compare Files (A − B)'}>
								<Button
									variant="ghost"
									size="icon"
									className="size-10 cursor-pointer"
									onClick={() => setShowDiffModal(true)}
								>
									<GitCompareArrows className="size-5" />
								</Button>
							</QuickTip>
							<QuickTip message={t.plot === '绘图' ? '原始数组表格视图（Panoply Array Grid）' : 'Array Grid View'}>
								<Button variant="ghost" size="icon" className="size-10 cursor-pointer" onClick={() => setShowArrayGrid(true)}>
									<Table2 className="size-5" />
								</Button>
							</QuickTip>
							<QuickTip message={t.plot === '绘图' ? '分屏并排同步对比' : 'Split-View Compare'}>
								<Button variant="ghost" size="icon" className="size-10 cursor-pointer" onClick={() => setShowSplitCompare(true)}>
									<Columns2 className="size-5" />
								</Button>
							</QuickTip>
							<QuickTip message={t.plot === '绘图' ? '矢量场叠加（Arrows / 流线）' : 'Vector / Streamline Overlay'}>
								<Button variant="ghost" size="icon" className="size-10 cursor-pointer" onClick={() => setShowVectorOverlay(!showVectorOverlay)}>
									<Wind className="size-5" style={{ color: showVectorOverlay ? "#38bdf8" : "var(--text-plot)" }} />
								</Button>
							</QuickTip>
							<QuickTip message={t.plot === '绘图' ? '导出可复现 Python 绘图脚本' : 'Export Python Script'}>
								<Button variant="ghost" size="icon" className="size-10 cursor-pointer" onClick={() => setShowPythonExportModal(true)}>
									<FileCode2 className="size-5" />
								</Button>
							</QuickTip>
						</>
					)}
					<QuickTip message={t.plot === '绘图' ? '命令面板 (Ctrl+K)' : 'Command Palette (Ctrl+K)'}>
						<Button variant="ghost" size="icon" className="size-10 cursor-pointer" onClick={() => setShowCommandPalette(true)}>
							<Command className="size-4" />
						</Button>
					</QuickTip>
					<ExportImageSettings />
					<ParameterExport />
					<PerformanceMode />
				</div>
			</div>
			{plotOn && <AxisBars />}
		</nav>
	);
});

export default Navbar;
