import { spawn } from 'child_process';
import type { Target } from './target.ts';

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

// any value but AAC-ELD is Opus: a camera without the setting keeps the encoder it had
export function parseEncoder(value: unknown): Encoder {
    return typeof value === 'string' && value.trim().toLowerCase() === 'aac-eld' ? 'aac-eld' : 'opus';
}

// a whole number of kbit/s from ELD_BITRATE_MIN to ELD_BITRATE_MAX, ELD_BITRATE_DEFAULT otherwise
export function parseEldBitrate(value: unknown): number {
    const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value.trim()) : NaN;
    return Number.isInteger(n) && n >= ELD_BITRATE_MIN && n <= ELD_BITRATE_MAX ? n : ELD_BITRATE_DEFAULT;
}

// the AAC-ELD ffmpeg: empty, or an absolute path in the Scrypted container
export function validateFfmpegPath(value: string): string {
    if (/[\x00-\x1f\x7f]/.test(value)) throw new Error('Chemin invalide : caractère de contrôle');
    if (value && !value.startsWith('/')) throw new Error('Chemin absolu attendu, ex. /opt/ffmpeg-fdk/ffmpeg');
    return value;
}

// ffmpeg paths and encoders that answered yes: a no is asked again (a mount fixed later is seen)
const hasEncoderYes = new Set<string>();

// whether this ffmpeg lists the encoder in -encoders (" A....D libfdk_aac   Fraunhofer FDK AAC"); false
// when it cannot run, fails, or does not answer within timeoutMs
export function ffmpegHasEncoder(ffmpegPath: string, encoder: string, timeoutMs = 5000): Promise<boolean> {
    const key = `${ffmpegPath}\n${encoder}`;
    if (hasEncoderYes.has(key)) return Promise.resolve(true);

    return new Promise(resolve => {
        let out = '';
        let settled = false;
        const settle = (yes: boolean) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (yes) hasEncoderYes.add(key);
            resolve(yes);
        };

        // stdin closed: an ffmpeg with stdin open reads it
        const cp = spawn(ffmpegPath, ['-hide_banner', '-encoders'], { stdio: ['ignore', 'pipe', 'ignore'] });
        const timer = setTimeout(() => {
            try { cp.kill('SIGKILL'); } catch { }
            settle(false);
        }, timeoutMs);

        cp.stdout?.on('data', data => {
            if (out.length < 1024 * 1024) out += data;
        });
        cp.on('error', () => settle(false));
        cp.on('close', code => {
            const line = new RegExp(`^\\s*A\\S*\\s+${encoder.replace(/[^\w-]/g, '')}\\s`, 'm');
            settle(code === 0 && line.test(out));
        });
    });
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

// the encoder of a session: Opus with the ffmpeg of Scrypted, or AAC-ELD with the ffmpeg set, refused
// with a message when it is not set or has no libfdk_aac
export async function resolveEncoder(stored: StoredEncoder, scryptedFfmpeg: () => Promise<string>,
    hasEncoder: (ffmpegPath: string, encoder: string) => Promise<boolean> = ffmpegHasEncoder): Promise<EncoderChoice> {
    if (parseEncoder(stored.encoder) === 'opus')
        return { encoder: 'opus', ffmpegPath: await scryptedFfmpeg(), eldBitrateKbps: ELD_BITRATE_DEFAULT };

    const ffmpegPath = (stored.eldFfmpegPath || '').trim();
    if (!ffmpegPath) throw new Error('Chemin du ffmpeg AAC-ELD non renseigné');
    if (!await hasEncoder(ffmpegPath, 'libfdk_aac'))
        throw new Error(`le ffmpeg ${ffmpegPath} ne répond pas ou n'a pas l'encodeur libfdk_aac : l'AAC-ELD est impossible`);
    return { encoder: 'aac-eld', ffmpegPath, eldBitrateKbps: parseEldBitrate(stored.eldBitrate) };
}

// the AAC-ELD bitrate setting: null to clear it (back to ELD_BITRATE_DEFAULT), or the whole number of kbit/s
export function parseBitrateSetting(value: unknown): string | null {
    if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return null;
    const n = typeof value === 'number' ? value : Number(String(value).trim());
    if (!Number.isInteger(n) || n < ELD_BITRATE_MIN || n > ELD_BITRATE_MAX)
        throw new Error(`Débit attendu de ${ELD_BITRATE_MIN} à ${ELD_BITRATE_MAX} kbit/s`);
    return String(n);
}

export interface StartPlan {
    ffmpegPath: string;
    encoder?: Encoder; // rtsp only
    eldBitrateKbps?: number; // rtsp only
}

// what a session starts with: a udp:// target (talkd, raw PCM) takes the ffmpeg of Scrypted and no encoder;
// an rtsp:// target the encoder of the camera
export async function startPlan(target: Target, stored: StoredEncoder, scryptedFfmpeg: () => Promise<string>,
    hasEncoder: (ffmpegPath: string, encoder: string) => Promise<boolean> = ffmpegHasEncoder): Promise<StartPlan> {
    if (target.kind === 'udp') return { ffmpegPath: await scryptedFfmpeg() };
    return resolveEncoder(stored, scryptedFfmpeg, hasEncoder);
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
    const encoder = parseEncoder(stored.encoder);
    const settings: EncoderSetting[] = [{
        key: 'encoder',
        title: 'Encodeur',
        description: 'Opus pour les caméras qui l\'acceptent (Logitech Circle View), avec le ffmpeg de Scrypted. '
            + 'AAC-ELD pour les caméras qui n\'acceptent que lui (Aqara G4), avec un ffmpeg construit avec libfdk_aac, '
            + 'que vous fournissez : il n\'est pas livré avec l\'extension.',
        value: encoder === 'aac-eld' ? 'AAC-ELD' : 'Opus',
        choices: ENCODER_CHOICES,
    }];
    if (encoder === 'aac-eld') {
        settings.push(
            {
                key: 'eldFfmpegPath',
                title: 'ffmpeg AAC-ELD',
                description: 'Chemin absolu, dans le conteneur Scrypted, d\'un ffmpeg construit avec libfdk_aac.',
                value: stored.eldFfmpegPath || '',
                placeholder: '/opt/ffmpeg-fdk/ffmpeg',
            },
            {
                key: 'eldBitrate',
                title: 'Débit AAC-ELD (kbit/s)',
                description: `De ${ELD_BITRATE_MIN} à ${ELD_BITRATE_MAX}, ${ELD_BITRATE_DEFAULT} par défaut. En dessous de 28 kbit/s, `
                    + 'libfdk_aac ajoute le SBR, que certaines caméras ne décodent pas.',
                value: parseEldBitrate(stored.eldBitrate),
                type: 'number',
            },
        );
    }
    return settings;
}
