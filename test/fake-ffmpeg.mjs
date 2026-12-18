#!/usr/bin/env node
// Fake ffmpeg for the tests. With -encoders: the encoder list, libfdk_aac in it when FAKE_FFMPEG_FDK=1.
// Otherwise: 5 RTP packets (MPEG4-GENERIC, one AU of 3 bytes each, 480 samples apart) to the rtp:// URL
// of its arguments, 30 ms apart, with its -payload_type. Its arguments go to FAKE_FFMPEG_ARGS as JSON.
import dgram from 'node:dgram';
import fs from 'node:fs';

const args = process.argv.slice(2);
if (process.env.FAKE_FFMPEG_ARGS) fs.writeFileSync(process.env.FAKE_FFMPEG_ARGS, JSON.stringify(args));
if (process.env.FAKE_FFMPEG_PID) fs.writeFileSync(process.env.FAKE_FFMPEG_PID, String(process.pid));

// FAKE_FFMPEG_SLEEP=1: an ffmpeg that does not answer (10 s before anything)
if (process.env.FAKE_FFMPEG_SLEEP === '1') await new Promise(r => setTimeout(r, 10000));

if (args.includes('-encoders')) {
    process.stdout.write('Encoders:\n V..... = Video\n A..... = Audio\n ------\n'
        + ' A....D aac                  AAC (Advanced Audio Coding)\n'
        + (process.env.FAKE_FFMPEG_FDK === '1' ? ' A....D libfdk_aac           Fraunhofer FDK AAC (codec aac)\n' : '')
        + ' A....D libopus              libopus Opus (codec opus)\n');
    process.exit(0);
}

const url = /^rtp:\/\/([^:/?]+):(\d+)/.exec(args.find(a => a.startsWith('rtp://')) || '');
if (!url) {
    process.stderr.write("pas d'URL rtp://\n");
    process.exit(1);
}
const i = args.indexOf('-payload_type');
const pt = i >= 0 ? Number(args[i + 1]) : 96;

const socket = dgram.createSocket('udp4');
let n = 0;
const send = () => {
    if (n === 5) return socket.close();
    const packet = Buffer.alloc(12 + 4 + 3);
    packet[0] = 0x80;
    packet[1] = 0x80 | (pt & 0x7f);
    packet.writeUInt16BE(n, 2);
    packet.writeUInt32BE(n * 480, 4);
    packet.writeUInt32BE(1234, 8);
    packet.writeUInt16BE(16, 12); // AU headers length: one header
    packet.writeUInt16BE(3 << 3, 14); // AU size 3
    packet.set([1, 2, 3], 16);
    socket.send(packet, Number(url[2]), url[1], () => {
        n++;
        setTimeout(send, 30);
    });
};
send();
