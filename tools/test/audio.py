import json, base64, numpy as np, sys
d = json.load(open('/tmp/audio.json'))
for k, v in d.items():
    x = np.frombuffer(base64.b64decode(v['b64']), dtype=np.int16).astype(np.float64) / 32767
    sr = 44100
    y = x[int(sr * 0.6):]
    rms = np.sqrt(np.mean(y ** 2)); peak = np.abs(y).max()
    w = np.hanning(len(y)); S = np.abs(np.fft.rfft(y * w)); f = np.fft.rfftfreq(len(y), 1 / sr)
    tot = (S ** 2).sum()
    bands = [(20, 120), (120, 400), (400, 1200), (1200, 4000), (4000, 12000)]
    share = [(S[(f >= a) & (f < b)] ** 2).sum() / tot for a, b in bands]
    top = f[np.argsort(S)[-6:][::-1]]
    cent = (f * S ** 2).sum() / tot
    print(f"{k:24s} rms {20*np.log10(rms+1e-9):6.1f} dB peak {20*np.log10(peak+1e-9):6.1f} dB (page peak {v['peak']:.2f}) centroid {cent:5.0f} Hz bands% {' '.join(f'{s*100:4.0f}' for s in share)} peaks {' '.join(f'{t:.0f}' for t in top)}")
