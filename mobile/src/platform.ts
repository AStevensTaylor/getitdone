// What this build runs on. The builds for Linux, Windows and Mac have their own copy of this file, in desktop/overlay.

export const computer: boolean = false;
export const device: string = "phone";
/** What only a computer has in the settings. */
export const ComputerSettings = () => null;
