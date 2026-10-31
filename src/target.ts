import { validateRtspUrl } from './rtsp.ts';

// Where the speech goes, chosen by the scheme of the setting:
// - rtsp://…?backchannel=1: a go2rtc backchannel (Opus RTP over interleaved TCP);
// - udp://host:port: raw PCM s16le 16 kHz mono in 640-byte datagrams (20 ms), the format talkd reads
//   (same as the returnAudioTarget of homebridge-camera-ffmpeg).
export type Target = { kind: 'rtsp', url: string } | { kind: 'udp', host: string, port: number };

export function parseTarget(url: string): Target {
    if (/[\s\x00-\x1f\x7f]/.test(url)) throw new Error('URL invalide : espace ou caractère de contrôle');
    let u: URL;
    try {
        u = new URL(url);
    } catch {
        throw new Error('URL invalide : ' + url);
    }
    if (u.protocol === 'rtsp:' || u.protocol === 'rtsps:') return { kind: 'rtsp', url: validateRtspUrl(url) };
    if (u.protocol !== 'udp:') throw new Error('URL invalide : schéma rtsp:// ou udp:// attendu');

    if (u.username || u.password) throw new Error('URL invalide : pas d\'identifiants dans udp://');
    if (!u.hostname) throw new Error('URL invalide : hôte manquant');
    if (u.pathname && u.pathname !== '/') throw new Error('URL invalide : pas de chemin dans udp://');
    if (u.search || u.hash) throw new Error('URL invalide : pas de paramètre dans udp://, le format est fixé (PCM 16 kHz, paquets de 640 octets)');
    if (!u.port) throw new Error('URL invalide : port manquant, ex. udp://<hôte>:1986');
    const port = Number(u.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('URL invalide : port hors de 1 à 65535');
    return { kind: 'udp', host: u.hostname, port };
}
