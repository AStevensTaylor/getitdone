import { pickDate } from "../src/layers";

export const DateTimePickerAndroid = { open: pickDate as (options: Parameters<typeof pickDate>[0] & { is24Hour?: boolean }) => void };
export default null;
