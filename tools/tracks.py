#!/usr/bin/env python3
"""Turn centrelines from TUMFTM/racetrack-database (LGPL-3.0) into control points for the game.
   tracks.py stats            -> table of candidates
   tracks.py build            -> writes src/core/trackdata.ts
"""
import sys, math, json
import numpy as np
SRC='/home/claude/vendor/racetrack-database/tracks/'
WIDTH=15.0

def load(name):
    a=np.loadtxt(SRC+name+'.csv',delimiter=',',comments='#')
    p=np.stack([a[:,0],-a[:,1]],1)
    if np.linalg.norm(p[0]-p[-1])<0.5: p=p[:-1]
    return p

def resample(p,step):
    q=np.vstack([p,p[:1]])
    d=np.r_[0,np.cumsum(np.linalg.norm(np.diff(q,axis=0),axis=1))]
    L=d[-1]; n=int(round(L/step)); s=np.arange(n)*L/n
    return np.stack([np.interp(s,d,q[:,0]),np.interp(s,d,q[:,1])],1),L

def smooth(p,sigma_pts):
    n=len(p); k=int(sigma_pts*3)+1
    w=np.exp(-0.5*(np.arange(-k,k+1)/sigma_pts)**2); w/=w.sum()
    out=np.zeros_like(p)
    for j,wj in zip(range(-k,k+1),w): out+=wj*np.roll(p,-j,axis=0)
    return out

def curvature(p,step):
    t=np.roll(p,-1,0)-np.roll(p,1,0)
    h=np.arctan2(t[:,1],t[:,0])
    dh=np.roll(h,-1)-np.roll(h,1)
    dh=(dh+np.pi)%(2*np.pi)-np.pi
    return dh/(2*step)   # sign: + = turning toward +z from +x

def kappa(p,w=3):
    t=np.roll(p,-w,0)-np.roll(p,w,0)
    h=np.arctan2(t[:,1],t[:,0])
    dh=np.roll(h,-w)-np.roll(h,w)
    dh=(dh+np.pi)%(2*np.pi)-np.pi
    seg=np.linalg.norm(np.roll(p,-w,0)-np.roll(p,w,0),axis=1)
    return dh/np.maximum(seg,1e-6)

def prep(name,scale,rmin=18.0):
    p=load(name)*scale
    p,L=resample(p,1.0)
    p=smooth(p,3.0)
    # Open up corners tighter than rmin: curvature flow, only where it is needed.
    for it in range(20000):
        k=kappa(p)
        tight=(np.abs(k)>1/rmin).astype(float)
        if tight.sum()==0: break
        m=smooth(tight[:,None],4.0)
        m=np.clip(m*4,0,1)
        p=p+0.45*m*(0.5*(np.roll(p,1,0)+np.roll(p,-1,0))-p)
        if it%100==99: p,L=resample(p,1.0)
    p,L=resample(p,1.0)
    p=smooth(p,1.5)
    return p,L

def gaps(p,hw):
    """Smallest distance from each point to a part of the track that is not its own neighbourhood, per side."""
    n=len(p); t=np.roll(p,-1,0)-np.roll(p,1,0); t/=np.linalg.norm(t,axis=1)[:,None]
    left=np.stack([t[:,1],-t[:,0]],1)   # up x fwd with x=x, z=y  -> (tz, -tx)
    gl=np.full(n,1e9); gr=np.full(n,1e9)
    idx=np.arange(n)
    for i in range(0,n):
        d=p-p[i]
        ad=np.abs(idx-i); ad=np.minimum(ad,n-ad)
        far=ad>60
        lat=d@left[i]; along=d@t[i]; dist=np.hypot(d[:,0],d[:,1])
        ok=far&(np.abs(along)<np.abs(lat)*1.3+4)
        l=ok&(lat>0); r=ok&(lat<0)
        if l.any(): gl[i]=dist[l].min()
        if r.any(): gr[i]=dist[r].min()
    return gl,gr,left,t

def stats():
    names=['Spielberg','BrandsHatch','Budapest','Oschersleben','Melbourne','Norisring']
    for nm in names:
        for sc in ((0.45,0.5) if nm!='Norisring' else (0.8,0.9)):
            p,L=prep(nm,sc)
            k=kappa(p)
            gl,gr,_,_=gaps(p[::2],WIDTH/2)
            g=min(gl.min(),gr.min())
            straight=0;best=0
            for v in np.abs(np.r_[k,k])<1/400:
                straight=straight+1 if v else 0; best=max(best,straight)
            print(f'{nm:14s} x{sc}: {L:6.0f} m  Rmin {1/np.abs(k).max():5.1f}  tight(<25m) {(np.abs(k)>1/25).sum():4d} m  corners(<60m) {(np.abs(k)>1/60).sum():4d} m  longest straight {best:4d} m  min gap {g:5.1f}')
if __name__=='__main__' and sys.argv[1:]==['stats']: stats()

TRACKS=[
 # id, source file, scale, display name, place, description
 ('noris','Norisring',0.9,'诺里斯环','纽伦堡 · 街道环线','两个发卡加一段蛇形，一分钟一圈，最适合练手。'),
 ('spiel','Spielberg',0.5,'施皮尔山','施蒂利亚 · 山坡赛道','直道长，弯不多但都很重，适合高速大角度。'),
 ('brands','BrandsHatch',0.5,'布兰兹谷','肯特 · 林间赛道','一路都在转，连续的中速弯，节奏感最好。'),
 ('buda','Budapest',0.5,'匈格罗宁','布达佩斯 · 丘陵赛道','弯接弯几乎没有直道，左右换边的功夫全在这里。'),
 ('oscher','Oschersleben',0.5,'奥舍斯环','马格德堡 · 平原赛道','紧凑多弯，发卡和回头弯一个接一个。'),
]

def build():
    out=[]
    for tid,src,sc,name,place,desc in TRACKS:
        p,L=prep(src,sc)
        n=len(p); k=kappa(p)
        # Start line: on the longest straight, with room for the grid behind it.
        straight=np.abs(k)<1/300
        best=(0,0); run=0
        for i in range(2*n):
            if straight[i%n]:
                run+=1
                if run>best[0]: best=(run,i)
            else: run=0
        slen,end=best; slen=min(slen,n-1); st=end-slen+1
        start=(st+int(min(max(118,0.62*slen),slen-35)))%n
        p=np.roll(p,-start,axis=0); k=np.roll(k,-start)
        hw=WIDTH/2
        gl,gr,left,t=gaps(p,hw)
        # Control points: closer together where the road bends.
        idx=[0]; i=0
        while True:
            R=1/max(abs(k[i]),1e-4)
            step=int(np.clip(0.42*R,6,24))
            if i+step>=n-4: break
            i+=step; idx.append(i)
        pts=[]
        for i in idx:
            bl=float(np.clip(gl[i]/2-0.3,hw+2.4,hw+9.0)); br=float(np.clip(gr[i]/2-0.3,hw+2.4,hw+9.0))
            if gl[i]/2-0.3<hw+2.4 or gr[i]/2-0.3<hw+2.4: print('  !! tight gap at',tid,i,gl[i],gr[i])
            kk=k[i]; kerb=0
            if abs(kk)>1/85: kerb=2 if kk<0 else 1      # 1 = left, 2 = right: the inside of the corner
            if abs(kk)>1/32: kerb=3
            pts.append([round(float(p[i,0]),2),round(float(p[i,1]),2),round(bl,1),round(br,1),kerb])
        # Corners: peaks of curvature.
        corners=[]
        a=np.abs(k)
        for j,i in enumerate(idx):
            lo=idx[j-1]; hi=idx[(j+1)%len(idx)]
            if a[i]>1/70 and a[i]>=a[lo] and a[i]>a[hi]:
                if not corners or j-corners[-1]>2: corners.append(j)
        m=len(idx)
        out.append(dict(id=tid,name=name,place=place,desc=desc,source=src,scale=sc,width=WIDTH,length=round(L),points=pts,corners=corners,sectors=[m//3,2*m//3]))
        print(f'{tid}: {L:.0f} m, {m} control points, {len(corners)} corners, start straight {slen} m (line {start})')
    ts='''/**
 * Track centrelines. GENERATED by tools/tracks.py — do not edit by hand.
 *
 * Source: TUMFTM/racetrack-database (https://github.com/TUMFTM/racetrack-database), LGPL-3.0, (c) Technical
 * University of Munich, Institute of Automotive Technology. The centrelines were scaled down, the tightest corners
 * opened up to an 18 m radius, the road given one constant width and the result sampled as control points.
 * This file is the only place that data lives; swap it for another build of the same data and the game still runs.
 *
 * Each point: [x, z, distance to the barrier on the left, on the right, kerbs (0 none, 1 left, 2 right, 3 both)].
 */
export interface TrackData {
  id: string;
  name: string;
  place: string;
  desc: string;
  source: string;
  scale: number;
  width: number;
  length: number;
  points: [number, number, number, number, number][];
  corners: number[];
  sectors: [number, number];
}

export const TRACK_DATA: TrackData[] = '''+json.dumps(out,ensure_ascii=False,separators=(',',':'))+';\n'
    open('/home/claude/game/src/core/trackdata.ts','w').write(ts)
    # overview plot
    import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
    fig,ax=plt.subplots(1,len(out),figsize=(4*len(out),4))
    for a,o in zip(ax,out):
        q=np.array([[x,z] for x,z,*_ in o['points']]); q=np.vstack([q,q[:1]])
        a.plot(q[:,0],-q[:,1],'-',lw=3); a.plot(q[0,0],-q[0,1],'ro'); a.plot(q[1,0],-q[1,1],'g.')
        a.set_aspect('equal'); a.set_title(o['source']+f" {o['length']} m")
    fig.savefig('/home/claude/work/plots/tracks.png',dpi=60)
if __name__=='__main__' and sys.argv[1:]==['build']: build()
