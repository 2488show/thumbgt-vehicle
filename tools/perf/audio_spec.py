"""频谱对比（报告 9）：python3 tools/perf/audio_spec.py <原始目录> <新目录> [文件...]
把两边的 mp3 用 ffmpeg 解码成 44.1 kHz 单声道，对齐（互相关找编码器延迟差）后比较：
  - 各频段能量（<250 Hz、250–2k、2k–8k、8k–12k、12k–16k、>16k，dB，相对原始全频能量）
  - 对数谱距离 LSD（dB，20 ms 帧，0–16 kHz，每帧低于峰值 60 dB 的分量不计；同一文件按原码率重编一次的 LSD 作为“重编本身”的参照）
  --radio：领航员片段（cd_*）两边先过 Codriver.ts 的 300–3400 Hz 带通再比（游戏里实际听到的）
  - 差信号的信噪比 SNR（dB）
"""
import subprocess, sys, os, glob
import numpy as np

def dec(p):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', p, '-ac', '1', '-ar', '44100', '-f', 'f32le', '-'], capture_output=True).stdout
    return np.frombuffer(raw, dtype=np.float32).astype(np.float64)

BANDS = [(0, 250), (250, 2000), (2000, 8000), (8000, 12000), (12000, 16000), (16000, 22050)]

def bands(x):
    X = np.abs(np.fft.rfft(x)) ** 2
    f = np.fft.rfftfreq(len(x), 1 / 44100)
    tot = X.sum() + 1e-20
    return [10 * np.log10(X[(f >= a) & (f < b)].sum() / tot + 1e-12) for a, b in BANDS]

def align(a, b):
    n = min(len(a), len(b), 44100)
    c = np.fft.irfft(np.fft.rfft(a[:n], 2 * n) * np.conj(np.fft.rfft(b[:n], 2 * n)))
    lag = int(np.argmax(np.abs(np.concatenate([c[-2000:], c[:2000]])))) - 2000
    if lag > 0: a = a[lag:]
    elif lag < 0: b = b[-lag:]
    m = min(len(a), len(b))
    return a[:m], b[:m], lag

def lsd(a, b, fmax=16000):
    w = 882; hop = 441; win = np.hanning(w)
    out = []
    for i in range(0, len(a) - w, hop):
        A = np.abs(np.fft.rfft(a[i:i + w] * win)) ** 2; B = np.abs(np.fft.rfft(b[i:i + w] * win)) ** 2
        f = np.fft.rfftfreq(w, 1 / 44100); k = f < fmax
        if A[k].sum() < 1e-9: continue
        # 以本帧原始谱峰值下 60 dB 为底（再低的分量被掩蔽、听不到，不计入）
        a_db = 10 * np.log10(A[k] + 1e-12); b_db = 10 * np.log10(B[k] + 1e-12)
        floor = a_db.max() - 60
        out.append(np.sqrt(np.mean((np.maximum(a_db, floor) - np.maximum(b_db, floor)) ** 2)))
    return float(np.mean(out)) if out else 0.0

def radio(x):
    # 和 Codriver.ts 一样的 300 Hz 高通 + 3.4 kHz 低通（二阶），用于比较领航员在游戏里实际听到的声音
    from scipy.signal import butter, sosfilt
    return sosfilt(butter(2, [300, 3400], btype='bandpass', fs=44100, output='sos'), x)

def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    use_radio = '--radio' in sys.argv
    o, n = args[0], args[1]
    names = args[2:] or sorted(os.path.basename(p) for p in glob.glob(os.path.join(n, '*.mp3')))
    print(f"{'文件':24s} {'KB 原→新':>13s}  {'频段能量差 dB: <250 250-2k 2k-8k 8k-12k 12k-16k >16k':>52s}  LSD dB  SNR dB")
    worst = []
    audible = []
    for name in names:
        a = dec(os.path.join(o, name)); b = dec(os.path.join(n, name))
        if use_radio and name.startswith('cd_'): a, b = radio(a), radio(b)
        a, b, lag = align(a, b)
        ba, bb = bands(a), bands(b)
        d = [y - x for x, y in zip(ba, bb)]
        snr = 10 * np.log10(np.sum(a ** 2) / (np.sum((a - b) ** 2) + 1e-20))
        L = lsd(a, b)
        worst.append((L, name))
        aud = max([abs(y) for x, y in zip(ba, d) if x > -40] or [0])
        audible.append((aud, name))
        print(f"{name:24s} {os.path.getsize(os.path.join(o, name)) / 1024:5.1f}→{os.path.getsize(os.path.join(n, name)) / 1024:5.1f}  " + ' '.join(f'{v:+6.1f}' for v in d) + f"   {L:5.2f}  {snr:5.1f}")
        print(f"{'':24s} {'原始频段占比 dB':>13s}  " + ' '.join(f'{v:6.1f}' for v in ba))
    audible.sort(reverse=True)
    print('占比高于 -40 dB 的频段里能量差最大的 5 个（dB）：', ', '.join(f'{n} {v:.1f}' for v, n in audible[:5]))
    print('LSD 中位数 %.2f dB' % float(np.median([l for l, _ in worst])))
    worst.sort(reverse=True)
    print('LSD 最大的 5 个：', ', '.join(f'{n} {l:.2f}' for l, n in worst[:5]))

main()
