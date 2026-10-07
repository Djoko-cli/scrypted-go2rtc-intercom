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

// test tone played by the "test speaker" button: 3 beeps at 880 Hz over 2 s
export const TEST_TONE_ARGS = ['-re', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=2,volume=enable=gte(mod(t\\,0.66)\\,0.33):volume=0'];
