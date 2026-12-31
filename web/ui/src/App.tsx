import { lazy, Suspense } from 'react';
import { Carousel } from './carousel/Carousel';
import { ChunkErrorBoundary } from './shell/ChunkErrorBoundary';
import { Header } from './shell/Header';
import { useLayoutEditorOpen } from './store/hooks';
import { VideoStage } from './video/VideoStage';
import { VoiceHud } from './voice/VoiceHud';

const LazyLayoutEditor = lazy(() =>
  import('./editor/LayoutEditor').then((m) => ({ default: m.LayoutEditor }))
);

export function App() {
  const layoutEditorOpen = useLayoutEditorOpen();
  return (
    <div id="mirrormere-app" className="relative box-border flex h-screen w-screen flex-col bg-canvas p-4 antialiased bg-scroll ae-ambient-backdrop">
      <Header />
      <Carousel />
      <VideoStage />
      <VoiceHud />
      {layoutEditorOpen ? (
        <ChunkErrorBoundary label="layout-editor" fallback={null}>
          <Suspense fallback={null}>
            <LazyLayoutEditor />
          </Suspense>
        </ChunkErrorBoundary>
      ) : null}
    </div>
  );
}
