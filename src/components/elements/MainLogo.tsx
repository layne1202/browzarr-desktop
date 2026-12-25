"use client";
import { PelagicLogo } from '../widgets/Icons';

// Signature Pelagic Spectral Ocean palette harmonized with the landing particle sphere & app icon
const PELAGIC_BRAND_PALETTE = {
  p1: "#ffd06f", // sunlit gold
  p2: "#e76254", // pelagic coral
  w1: "#1e466e", // deep abyssal blue
  w2: "#3b8cb8", // mid-water cerulean
  w3: "#72bcd5", // surface cyan
};

export const MainLogo = ({ style }: { style?: React.CSSProperties }) => {
  const defaultStyle: React.CSSProperties = {
    position: 'absolute',
    width: '50%',
    left: '50%',
    bottom: '11.5%',
    transform: 'translateX(-50%)',
    color: 'var(--logo-text)',
    animation: 'logo-pulse 5s ease-in-out infinite',
  };
  const thisStyle = { ...defaultStyle, ...style };

  return (
    <div
      style={{
        position: 'absolute',
        zIndex: 5,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
      }}
    >
      <PelagicLogo
        style={thisStyle}
        p1={PELAGIC_BRAND_PALETTE.p1}
        p2={PELAGIC_BRAND_PALETTE.p2}
        w1={PELAGIC_BRAND_PALETTE.w1}
        w2={PELAGIC_BRAND_PALETTE.w2}
        w3={PELAGIC_BRAND_PALETTE.w3}
      />
    </div>
  );
};
