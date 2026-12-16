#!/opt/anaconda3/bin/python3.13
import os
import sys
import time
import subprocess
import socket
import argparse
from playwright.sync_api import sync_playwright

def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', default='/tmp/thumb_gt_rally_shots')
    parser.add_argument('--mode', default='baseline', choices=['baseline', 'round1', 'round2', 'round3', 'round4', 'all'])
    args = parser.parse_args()

    os.makedirs(args.out, exist_ok=True)
    port = free_port()
    root = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
    proc = subprocess.Popen(
        ['npx', 'vite', 'preview', '--host', '127.0.0.1', '--port', str(port), '--strictPort'],
        cwd=root,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    time.sleep(1.5)
    url = f'http://127.0.0.1:{port}/'
    errors = []

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                channel='chrome',
                headless=True,
                args=['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'],
            )

            def open_page(w, h, touch=True):
                ctx = browser.new_context(viewport={'width': w, 'height': h}, device_scale_factor=2, has_touch=touch)
                page = ctx.new_page()
                page.on('pageerror', lambda e: errors.append(f'PAGEERROR: {e}'))
                page.on('console', lambda m: errors.append(f'CONSOLE {m.type}: {m.text}') if m.type == 'error' else None)
                page.goto(url)
                page.wait_for_function('() => window.__game && window.__game.phase === "garage"', timeout=20000)
                time.sleep(0.4)
                return ctx, page

            if args.mode == 'baseline':
                ctx, page = open_page(390, 844)
                page.screenshot(path=os.path.join(args.out, 'baseline_garage.png'))
                ctx.close()
            else:
                # Full visual suite driven by debug hooks added in Round 1-4
                # Landscape 960x448 (1:1 aspect with reference video frames) + Portrait 390x844 (0.5x mobile POV)
                ctxL, pageL = open_page(960, 448, touch=False)
                ctxP, pageP = open_page(390, 844, touch=True)

                def run_captures(page, tag):
                    # Wait for optional debug hooks if present
                    has_vis = page.evaluate('() => typeof window.__game.debug.visualTest === "function"')
                    if not has_vis:
                        page.screenshot(path=os.path.join(args.out, f'{tag}_garage.png'))
                        return
                    shots = page.evaluate('(m) => window.__game.debug.visualTest(m)', args.mode)
                    for name in shots:
                        page.evaluate('(n) => window.__game.debug.setVisualShot(n)', name)
                        time.sleep(0.15)
                        page.screenshot(path=os.path.join(args.out, f'{tag}_{name}.png'))
                        info = page.evaluate('() => ({ tri: window.__game.debug.triangles, calls: window.__game.debug.calls })')
                        print(f'  [{tag}_{name}] tris={info["tri"]} calls={info["calls"]}', flush=True)

                run_captures(pageL, 'land')
                run_captures(pageP, 'port')
                ctxL.close()
                ctxP.close()

            browser.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()
        if errors:
            print('Errors:', errors, flush=True)

    print('Errors:', errors)
    if errors:
        sys.exit(1)

if __name__ == '__main__':
    main()
