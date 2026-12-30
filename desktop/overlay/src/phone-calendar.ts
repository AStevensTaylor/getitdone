// A computer's own calendar isn't read. See mobile/src for the phone's.

export interface PhoneEvent { id: string; title: string; start: number; end: number; allDay: boolean; free: boolean }
export const usePhoneCalendar = () => false;
export const setPhoneCalendar = async (_on: boolean): Promise<void> => {};
export const phoneEvents = async (_from: Date, _to: Date): Promise<PhoneEvent[]> => [];
export const busyTimes = async (): Promise<Array<{ start: string; end: string }>> => [];
