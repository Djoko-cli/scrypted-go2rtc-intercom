// Encoder of the speech, chosen per camera: Opus (cameras that accept it, as the Logitech Circle View)
// with the ffmpeg of Scrypted, or AAC-ELD (cameras without Opus, as the Aqara G4) with an ffmpeg built
// with libfdk_aac, which this extension does not provide (its license forbids redistribution).
export type Encoder = 'opus' | 'aac-eld';

// choices shown in the settings
export const ENCODER_CHOICES = ['Opus', 'AAC-ELD'];

// AAC-ELD bitrate, kbit/s: below 28 kbit/s (mono, 16 kHz) libfdk_aac adds SBR by itself
export const ELD_BITRATE_DEFAULT = 32;
export const ELD_BITRATE_MIN = 16;
export const ELD_BITRATE_MAX = 64;

export function parseEncoder(value: unknown): Encoder {
    return 'opus';
}

export function parseEldBitrate(value: unknown): number {
    return 0;
}

export function validateFfmpegPath(value: string): string {
    return value;
}

export function ffmpegHasEncoder(ffmpegPath: string, encoder: string, timeoutMs = 5000): Promise<boolean> {
    return Promise.resolve(false);
}

// what the mixin storage holds for the encoder of a camera
export interface StoredEncoder {
    encoder?: string | null;
    eldFfmpegPath?: string | null;
    eldBitrate?: string | null;
}

export interface EncoderChoice {
    encoder: Encoder;
    ffmpegPath: string;
    eldBitrateKbps: number;
}

export async function resolveEncoder(stored: StoredEncoder, scryptedFfmpeg: () => Promise<string>,
    hasEncoder: (ffmpegPath: string, encoder: string) => Promise<boolean> = ffmpegHasEncoder): Promise<EncoderChoice> {
    return { encoder: 'opus', ffmpegPath: await scryptedFfmpeg(), eldBitrateKbps: ELD_BITRATE_DEFAULT };
}

// a setting of the encoder, without its group: the mixin adds the group and the key prefix
export interface EncoderSetting {
    key: string;
    title: string;
    description: string;
    value: string | number;
    choices?: string[];
    type?: 'number';
    placeholder?: string;
}

export function encoderSettings(stored: StoredEncoder): EncoderSetting[] {
    return [];
}
