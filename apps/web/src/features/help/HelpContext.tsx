import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useData } from '@/app/data';
import { tourById } from './tours';
import type { TourId } from './tours';
import { HelpSlidesSheet } from './HelpSlidesSheet';
import { SpotlightOverlay } from './SpotlightOverlay';

interface HelpApi {
  openSlides: (tourId: TourId) => void;
  startSpotlight: (tourId: TourId) => void;
}

const HelpContext = createContext<HelpApi>({ openSlides: () => {}, startSpotlight: () => {} });
export const useHelp = (): HelpApi => useContext(HelpContext);

export function HelpProvider({ children }: Readonly<{ children: ReactNode }>) {
  const { store } = useData();
  const navigate = useNavigate();
  const router = useRouter();
  const [slidesFor, setSlidesFor] = useState<TourId | null>(null);
  const [spotlight, setSpotlight] = useState<{ tourId: TourId; step: number } | null>(null);

  const markSeen = useCallback(
    (tourId: TourId) => void store.metaPut(`tutorialSeen_${tourId}`, true).catch(() => undefined),
    [store],
  );

  const openSlides = useCallback((tourId: TourId) => setSlidesFor(tourId), []);
  const startSpotlight = useCallback(
    (tourId: TourId) => {
      const tour = tourById(tourId);
      if (!tour.screen) return;
      setSlidesFor(null);
      markSeen(tourId);
      // 'current' = run where the help button lives; param routes (a space's accounts screen) cannot be navigated to blindly.
      // Already there, no step: the slides' history entry differs from the screen's, so the router would push the screen a
      // second time, and the back after the tour would land on it without moving
      if (tour.screen !== 'current' && router.state.location.pathname !== tour.screen) void navigate({ to: tour.screen });
      setSpotlight({ tourId, step: 0 });
    },
    [navigate, router, markSeen],
  );

  const api = useMemo(() => ({ openSlides, startSpotlight }), [openSlides, startSpotlight]);

  return (
    <HelpContext.Provider value={api}>
      {children}
      <HelpSlidesSheet
        tourId={slidesFor}
        onClose={() => setSlidesFor(null)}
        onDone={(tourId) => {
          markSeen(tourId);
          setSlidesFor(null);
        }}
        onInteractive={startSpotlight}
      />
      {spotlight && (
        <SpotlightOverlay
          tour={tourById(spotlight.tourId)}
          step={spotlight.step}
          onStep={(step) => setSpotlight({ ...spotlight, step })}
          onEnd={() => setSpotlight(null)}
        />
      )}
    </HelpContext.Provider>
  );
}
