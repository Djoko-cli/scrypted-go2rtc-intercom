// ffmpeg arguments: any FFmpegInput (HomeKit speech, test tone) -> Opus 48 kHz mono, 20 ms frames, RTP to a local UDP port
export function opusRtpArgs(inputArguments: string[], payloadType: number, ssrc: number, port: number): string[] {
    return [
        '-hide_banner', '-loglevel', 'error',
        '-fflags', '+nobuffer', '-flags', 'low_delay', '-analyzeduration', '0', '-probesize', '32',
        ...inputArguments,
        '-vn', '-sn', '-dn',
        '-acodec', 'libopus', '-application', 'voip', '-frame_duration', '20',
        '-ar', '48000', '-ac', '1', '-b:a', '32k',
        '-payload_type', String(payloadType), '-ssrc', String(ssrc),
        '-f', 'rtp', `rtp://127.0.0.1:${port}?pkt_size=1200`,
    ];
}

// ffmpeg arguments: any FFmpegInput -> AAC-ELD 16 kHz mono, frames of 480 samples (30 ms), one frame per RTP
// packet, to a local UDP port; needs an ffmpeg built with libfdk_aac
export function eldRtpArgs(inputArguments: string[], payloadType: number, ssrc: number, port: number, bitrateKbps: number): string[] {
    return [
        '-hide_banner', '-loglevel', 'error',
        '-fflags', '+nobuffer', '-flags', 'low_delay', '-analyzeduration', '0', '-probesize', '32',
        ...inputArguments,
        '-vn', '-sn', '-dn',
        // -frame_length 480: HomeKit frames (512 without it); +global_header: libfdk_aac refuses RTP without it;
        // below 28 kbit/s libfdk_aac adds SBR by itself
        '-acodec', 'libfdk_aac', '-profile:a', 'aac_eld', '-ar', '16000', '-ac', '1',
        '-frame_length', '480', '-flags', '+global_header', '-b:a', `${bitrateKbps}k`,
        // -muxdelay 0: one frame per RTP packet (ffmpeg groups up to 0.7 s of frames otherwise)
        '-payload_type', String(payloadType), '-ssrc', String(ssrc), '-muxdelay', '0',
        '-f', 'rtp', `rtp://127.0.0.1:${port}?pkt_size=1200`,
    ];
}

// ffmpeg arguments: any FFmpegInput -> raw PCM s16le 16 kHz mono, 640-byte UDP datagrams (20 ms), the format talkd reads
export function pcmUdpArgs(inputArguments: string[], host: string, port: number): string[] {
    return [
        '-hide_banner', '-loglevel', 'error',
        '-fflags', '+nobuffer', '-flags', 'low_delay', '-analyzeduration', '0', '-probesize', '32',
        ...inputArguments,
        '-vn', '-sn', '-dn',
        // resampled first, then cut into frames of 320 samples: ffmpeg sends each frame as soon as it is ready,
        // so one 20 ms datagram of 640 bytes per frame
        '-acodec', 'pcm_s16le', '-ar', '16000', '-ac', '1', '-af', 'aresample=16000,asetnsamples=n=320',
        '-f', 's16le', `udp://${host}:${port}?pkt_size=640`,
    ];
}

// test tone played by the "test speaker" button: 3 beeps at 880 Hz over 2 s
const TEST_TONE = 'sine=frequency=880:duration=2,volume=enable=gte(mod(t\\,0.66)\\,0.33):volume=0';
export const TEST_TONE_ARGS = ['-re', '-f', 'lavfi', '-i', TEST_TONE];
// same beeps for the UDP mode, paced by arealtime instead of -re: -re sends its first 0.5 s at once
// (readrate_initial_burst), more than the 200 ms buffer of talkd, which would drop the first beep
export const TEST_TONE_UDP_ARGS = ['-f', 'lavfi', '-i', TEST_TONE + ',arealtime'];
