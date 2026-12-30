import { requireNativeModule } from "expo";

interface DeviceKey {
  attest(challenge: string): Promise<string[]>;
  signPhoto(uri: string, source: string, at: string, path: string): Promise<{ device: string; signature: string }>;
  signProof(kind: string, value: string, at: string, path: string): Promise<{ device: string; signature: string }>;
}
export default requireNativeModule<DeviceKey>("DeviceKey");
