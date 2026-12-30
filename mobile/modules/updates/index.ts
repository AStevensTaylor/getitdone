import { requireNativeModule } from "expo";

interface Updates {
  /** What's running now. A build with a higher code is newer. */
  version: string;
  code: number;
  /** Whether Android can install an update without asking each time, once it's allowed at all. */
  canBeQuiet: boolean;
  /** The SHA-256 of the installed app's file, in hex. */
  installedHash(): Promise<string>;
  /** What a downloaded file is. A code of 0: it isn't this app. */
  inspect(path: string): Promise<{ hash: string; version: string; code: number }>;
  /** Whether what's downloaded now may cost money. */
  metered(): boolean;
  /** Whether Android lets this app install updates, and the page where that's turned on. */
  allowed(): boolean;
  askAllowed(): void;
  /**
   * Install this file over the app, which closes it. Only comes back when that didn't happen yet, and says why: "asked"
   * when Android is asking the person. `quietly`: give up instead of asking, or if the app is opened meanwhile ("in use").
   */
  install(path: string, quietly: boolean): Promise<string>;
}
export default requireNativeModule<Updates>("Updates");
