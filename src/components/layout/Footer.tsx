import './css/Footer.css';
import { useImageExportStore } from "@/stores/ImageExportStore";
import { useShallow } from "zustand/shallow";

const Footer = () => {
  const { previewExtent } = useImageExportStore(useShallow(s => ({ previewExtent: s.previewExtent })));
  return (
    <div
      className="footer"
      style={{ visibility: previewExtent ? 'hidden' : 'visible' }}
    >
      <div className="flex items-center gap-2 text-xs text-muted-foreground font-medium tracking-wide">
        <span>Pelagic</span>
        <span className="opacity-60 font-mono text-[11px]">v{process.env.NEXT_PUBLIC_APP_VERSION || '0.10.2'}</span>
      </div>
      <div className="expandable-text text-xs text-muted-foreground">
        <span>© 2026 layne</span>
      </div>
    </div>
  );
};

export default Footer;
