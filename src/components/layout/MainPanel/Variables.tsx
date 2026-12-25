"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import { TbVariable } from "react-icons/tb";
import { Loader2 } from "lucide-react";
import { useGlobalStore } from '@/stores/GlobalStore';
import { useShallow } from "zustand/shallow";
import { Separator } from "@/components/ui/separator";
import { GetDimInfo } from "@/lib/helpers";
import { GetAttributes } from "@/data/zarr/ZarrLoaderLRU";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Button } from "@/components/ui/button-enhanced";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { MetaData } from './MetaData'
import { PanelButton, usePanelSide } from './PanelButton';
import { useT } from '@/lib/i18n';

const Variables = () => {
  const { t } = useT();
  const popoverSide = usePanelSide();
  const [openMetaPopover, setOpenMetaPopover] = useState(false);

  const [showMeta, setShowMeta] = useState(false);
  const { variables, zMeta, metadata, initStore, openVariables, detectedTime, setMetadata, setOpenVariables } = useGlobalStore(
    useShallow((state) => ({
      variables: state.variables,
      zMeta: state.zMeta,
      metadata: state.metadata,
      initStore: state.initStore,
      openVariables: state.openVariables,
      detectedTime: state.detectedTime,
      setMetadata: state.setMetadata,
      setOpenVariables: state.setOpenVariables
    }))
  );

  const [selectedVar, setSelectedVar] = useState<string | null>(null);
  const [isLoadingVar, setIsLoadingVar] = useState<string | null>(null);
  const activeRequest = useRef<string | null>(null);
  const isInteractingWithMeta = useRef(false);
  const [meta, setMeta] = useState<any>(null);
  const [query, setQuery] = useState("");
  // root *open by default* (collapsible but starts open)
  const [openAccordionItems, setOpenAccordionItems] = useState<string[]>(["root"]);

  // Build nested variable tree
  const tree = useMemo(() => {
    const q = query.toLowerCase().trim();
    let filteredVars = variables ?? [];

    if (q) {
      filteredVars = filteredVars.filter((variable) =>
        variable.toLowerCase().includes(q)
      );
    }

    const buildTree = (vars: string[]) => {
      const t: any = {};
      vars.forEach((v) => {
        const parts = v.split("/");
        let current = t;
        parts.forEach((p, i) => {
          if (!current[p]) current[p] = i === parts.length - 1 ? null : {};
          current = current[p];
        });
      });
      return t;
    };

    return buildTree(filteredVars);
  }, [query, variables]);

  // Get all group paths (for auto-open when searching)
  const getGroupPaths = (subtree: any, basePath = ""): string[] => {
    let paths: string[] = [];
    Object.entries(subtree).forEach(([key, value]) => {
      const currentPath = basePath ? `${basePath}/${key}` : key;
      if (value && typeof value === "object") {
        paths.push(currentPath);
        paths = paths.concat(getGroupPaths(value, currentPath));
      }
    });
    return paths;
  };

  // Auto-open accordions that contain matches
  useEffect(() => {
    if (query.trim()) {
      const openPaths = getGroupPaths(tree);
      setOpenAccordionItems(["root", ...openPaths]);
    } else {
      // when not searching keep root open by default
      setOpenAccordionItems(["root"]);
    }
  }, [query, tree]);

  const handleOpenChange = (open: boolean) => {
    if (!open && isInteractingWithMeta.current) {
      return; // Do not close if interacting with Meta popovers/portals
    }
    setOpenVariables(open);
  };

  const openMeta = () => popoverSide === "left" ? setOpenMetaPopover(true) : setShowMeta(true);

  // Handle variable selection
  const handleVariableSelect = (val: string) => {
    if (selectedVar === val && meta?.name === val && metadata) {
      openMeta();
      return;
    }

    setIsLoadingVar(val);
    setSelectedVar(val);
    setMeta(null);
    setMetadata(null);
    activeRequest.current = val;

    Promise.all([GetDimInfo(val), GetAttributes(val)]).then(([dimInfo, attr]) => {
      if (activeRequest.current !== val) return;
      const relevant = zMeta?.find((e: any) => e.name === val);
      if (relevant) {
        setMeta({
          ...relevant,
          dimInfo: {
            dimArrays: dimInfo.dimArrays,
            dimNames: dimInfo.dimNames,
            dimUnits: dimInfo.dimUnits,
          },
        });
      }
      setMetadata(attr);
      setIsLoadingVar(null);
      openMeta();
    }).catch((err) => {
      if (activeRequest.current === val) {
        setIsLoadingVar(null);
      }
      console.error("Failed to fetch dimension info or attributes:", err);
    });
  };

  useEffect(() => {
    setSelectedVar(null);
    setMeta(null);
    setMetadata(null);
  }, [initStore, setMetadata]);

  // Variable item renderer (keeps separator between variables in same group)
  const VariableItem = ({ val, idx, arrayLength }: { val: string; idx: number; arrayLength: number }) => {
    const variableName = val.split('/').pop() || val;
    const isLastItem = idx === arrayLength - 1;

    return (
      <React.Fragment key={val}>
        <div
          className={`cursor-pointer pl-2 py-1 text-sm rounded flex items-center justify-between transition-colors ${
            selectedVar === val 
              ? "bg-primary text-primary-foreground" 
              : "hover:bg-muted"
          }`}
          onClick={() => handleVariableSelect(val)}
        >
          <span>{variableName}</span>
          {isLoadingVar === val && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
        </div>
        {!isLastItem && <Separator className="my-1" />}
      </React.Fragment>
    );
  };

  // render a subtree inside an Accordion (ensures AccordionItem children are direct children of an Accordion)
  const renderSubtreeAccordion = (subtree: any, basePath = "") => {
    // Determine entries (keep variables first then groups for clarity)
    const entries = Object.entries(subtree);
    const variableEntries = entries.filter(([_, v]) => v === null);
    const groupEntries = entries.filter(([_, v]) => v && typeof v === "object");
    return (
      <Accordion
        key={basePath || "__root_inner__"}
        type="multiple"
        value={openAccordionItems}
        onValueChange={setOpenAccordionItems}
        className="w-full"
      >
        {/* variables at this level */}
        {variableEntries.length > 0 && (
          <div className="px-1">
            {variableEntries.map(([name], idx) => {
              const varPath = basePath ? `${basePath}/${name}` : name;
              return (
                <VariableItem
                  key={varPath}
                  val={varPath}
                  idx={idx}
                  arrayLength={variableEntries.length}
                />
              );
            })}
          </div>
        )}

        {/* groups at this level */}
        {groupEntries.map(([name, subtreeValue]) => {
          const currentPath = basePath !== '' ? `${basePath}/${name}` : name;
          return (
            <AccordionItem key={currentPath} value={currentPath}>
              <AccordionTrigger className="cursor-pointer pl-2">
                {name}
              </AccordionTrigger>
              <AccordionContent className="flex flex-col pl-2">
                {/* recursively render children inside their own Accordion */}
                {renderSubtreeAccordion(subtreeValue, currentPath)}
              </AccordionContent>
            </AccordionItem>
          );
        })}
      </Accordion>
    );
  };

  // 1D-only station / mooring / ragged CTD variables (displayed gracefully when no 2D+ grids exist)
  const oneDimSummary = useMemo(() => {
    if ((variables?.length ?? 0) > 0) return [];
    const list = (zMeta as any[] | undefined) ?? [];
    return list
      .filter((m) => Array.isArray(m?.shape) && m.shape.length === 1)
      .slice(0, 16)
      .map((m) => ({
        name: String(m.name),
        len: Number(m.shape[0]),
        units: Array.isArray(m.attributes?.units) ? m.attributes.units[0] : (m.attributes?.units ?? ''),
      }));
  }, [variables, zMeta]);

  const zh = t.plot === '绘图';

  // render full Variable list under "root" accordion item
  const VariableList = (
    <div className="overflow-y-auto flex-1 [&::-webkit-scrollbar]:hidden">
      {Object.keys(tree).length > 0 ? (
        <Accordion
          type="multiple"
          className="w-full"
          value={openAccordionItems}
          onValueChange={setOpenAccordionItems}
        >
          <AccordionItem key="root" value="root">
            <AccordionContent className="flex flex-col">
              {/* render the top-level subtree inside its own Accordion so nested AccordionItems are legal */}
              {renderSubtreeAccordion(tree, "")}
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      ) : query ? (
        <div className="text-center text-muted-foreground py-2">
          {t.noVarMatch}
        </div>
      ) : oneDimSummary.length > 0 ? (
        <div className="space-y-2 p-2 text-xs text-muted-foreground">
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-amber-300 leading-relaxed">
            {zh
              ? '此文件仅包含 1D 站点 / 时间序列变量，不含二维或三维网格，已隐藏空间绘图入口。'
              : 'This file contains only 1D station / time-series variables (no 2D/3D grid).'}
          </div>
          <div className="max-h-[180px] overflow-y-auto divide-y divide-border/50 rounded-lg border border-border/60">
            {oneDimSummary.map((v) => (
              <div key={v.name} className="flex items-center justify-between px-2.5 py-1.5 font-mono text-[11px]">
                <span className="text-foreground truncate">{v.name}</span>
                <span className="text-muted-foreground shrink-0 ml-2">
                  ({v.len}){v.units ? ` ${String(v.units).slice(0, 18)}` : ''}
                </span>
              </div>
            ))}
          </div>
          <Button
            variant="secondary"
            size="sm"
            className="w-full cursor-pointer text-xs"
            onClick={() => {
              setOpenVariables(false);
              import('@/stores/PlotStore').then((m) => m.usePlotStore.getState().setShowMetaModal(true));
            }}
          >
            {zh ? '查看完整元数据' : 'Inspect Full Metadata'}
          </Button>
        </div>
      ) : (
        <div className="text-center text-muted-foreground py-2">
          {t.noVarsAvailable}
        </div>
      )}
    </div>
  );

  return (
    <>
      <Popover open={openVariables} onOpenChange={handleOpenChange}>
        <PopoverTrigger asChild>
          <PanelButton icon={<TbVariable className="size-8" />} tooltip={t.selectVariable} />
        </PopoverTrigger>
        <PopoverContent
          side={popoverSide}
          className="max-h-[50vh] overflow-hidden flex flex-col"
          onInteractOutside={(e) => {
            const target = e.target as HTMLElement;
            if (
              target.closest('[data-meta-popover]') ||
              target.closest('.metadata-dialog') ||
              target.closest('[data-slot="combobox-content"]') ||
              target.closest('[role="dialog"]') ||
              target.closest('[role="listbox"]') ||
              target.closest('[data-radix-popper-content-wrapper]')
            ) {
              e.preventDefault();
            }
          }}
        >
          {detectedTime?.label && (
            <div className="mb-2 flex items-center justify-between rounded-lg bg-sky-500/10 border border-sky-500/25 px-2.5 py-1 text-[11px] font-mono text-sky-400">
              <span>{zh ? '识别时间' : 'Time'}</span>
              <span>
                {detectedTime.label}
                <span className="ml-1 opacity-75 text-[10px]">
                  ({detectedTime.source === 'filename' ? (zh ? '文件名' : 'filename') : (zh ? '时间维' : 'var')})
                </span>
              </span>
            </div>
          )}
          <div className="flex items-center gap-2 mb-4 justify-center max-w-[240px] md:max-w-sm mx-auto flex-shrink-0">
            <Input
              placeholder={t.searchVariable}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="flex-1"
            />
            <Button variant="secondary" onClick={() => setQuery("")}>
              {t.clear}
            </Button>
          </div>
          {VariableList}
        </PopoverContent>
      </Popover>

      {popoverSide === "left" && (
        <Popover open={openMetaPopover} onOpenChange={setOpenMetaPopover}>
          <PopoverTrigger asChild>
            <div
              className="absolute -top-8" // adjust top position as needed
              style={{
                left: `-${280}px`, // move to left of variable popover
              }}
            />
          </PopoverTrigger>
          <PopoverContent
            data-meta-popover
            side="left"
            align="start"
            className="max-h-[80vh] overflow-y-auto w-[350px]"
          >
            {metadata && meta && (
              <MetaData
                meta={meta}
                metadata={metadata}
                onPlotComplete={() => {
                  setOpenMetaPopover(false);
                  setShowMeta(false);
                  setOpenVariables(false);
                }}
              />
            )}
          </PopoverContent>
        </Popover>
      )}
      {popoverSide === "top" && (
        <Dialog open={showMeta} onOpenChange={setShowMeta} modal={false}>
          <DialogContent className="w-[95vw] max-w-[95vw] sm:max-w-[85vw] md:max-w-2xl max-h-[80vh] overflow-y-auto px-4 sm:px-6">
            <DialogTitle>{ }</DialogTitle>
            <DialogDescription className="sr-only">Variables configuration dialog</DialogDescription>
            <div className="-mt-4">
              {meta && metadata && (
                <MetaData
                  meta={meta}
                  metadata={metadata}
                  onPlotComplete={() => {
                    setOpenMetaPopover(false);
                    setShowMeta(false);
                    setOpenVariables(false);
                  }}
                />
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
};

export default Variables;