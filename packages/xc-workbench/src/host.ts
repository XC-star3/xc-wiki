export type RobotAccessTier = 'telemetry-readonly' | 'motion-control';

export interface RobotTokenGrant {
  tier: RobotAccessTier;
  token: string;
  expiresAt: number;
  issuedBy: string;
  webrtcUrl?: string;
  error?: string;
}

export type RobotTokenProvider = (tier: RobotAccessTier, passphrase?: string) => Promise<RobotTokenGrant>;

export interface StudioTheme {
  colorScheme: 'light' | 'dark';
  themeLabel?: string;
}
