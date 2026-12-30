import { requireNativeModule } from "expo";

declare class WidgetModule {
  /** Keep what the home screen widget shows, and have it redrawn. The format is in src/widget.ts. */
  show(snapshot: string): void;
}
export default requireNativeModule<WidgetModule>("Widget");
