"use client";
import { useState } from "react";
import dynamic from "next/dynamic";

const NinjaGlassFilter = dynamic(() => import("./NinjaGlassFilter"), { ssr: false });
const SunglassesFilter = dynamic(() => import("./SunglassFilter"), { ssr: false });
const MaskFilter = dynamic(() => import("./MaskFilter"), { ssr: false });
const TouchupFilter = dynamic(() => import("./TouchupFilter"), { ssr: false });
const MakeupFilter = dynamic(() => import("./MakeupFilter"), { ssr: false });
const MaskCalibrator = dynamic(() => import("./MaskCalibrator"), { ssr: false });
const CatWomenFilter = dynamic(() => import("./CatWomenFilter"), { ssr: false });

const FILTERS = [
  { id: "sunglass", label: "Sun Glass", Component: SunglassesFilter },
  { id: "ninja", label: "Ninja Glass", Component: NinjaGlassFilter },
  { id: "mask", label: "Mask", Component: MaskFilter },
  { id: "catwomen", label: "Cat Women", Component: CatWomenFilter },
  { id: "touchup", label: "Touch Up", Component: TouchupFilter },
  { id: "makeup", label: "Make Up", Component: MakeupFilter },
  { id: "calibrate", label: "Calibrate Mask", Component: MaskCalibrator },
];

export default function FilterSwitcher() {
  const [active, setActive] = useState("sunglass");
  const { Component } = FILTERS.find(f => f.id === active);

  return (
    <div className="relative min-h-screen bg-zinc-950">
      {/* Floating filter selector */}
      <div className="fixed top-5 left-1/2 -translate-x-1/2 z-50 flex gap-3 bg-black/60 backdrop-blur-md px-5 py-2.5 rounded-full border border-white/10 shadow-xl">
        {FILTERS.map(({ id, label }) => (
          <button
            key={id}
            onClick={() => setActive(id)}
            className={`px-4 py-1.5 rounded-full text-sm font-semibold tracking-wide transition-all ${active === id
              ? "bg-indigo-600 text-white shadow-md shadow-indigo-500/40"
              : "text-white/50 hover:text-white/80"
              }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* key forces full unmount + remount on every filter switch */}
      <Component key={active} />
    </div>
  );
}
