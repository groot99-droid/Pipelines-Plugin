"""Cuts the models out of the dark backdrop of their pictures, so /scenes/models/ can show them on paper.

    python web/scripts/cut-models.py --thumbs <room3d>/site/img/models [--only id,id]

Nothing is rendered: it works from the pictures there are. All of them share one backdrop, so the backdrop is worked
out from the whole pile, and what differs from it is the model. A shadow on the ground becomes a thin wash of ink.
Writes web/site/public/model-cuts/<slug>.webp (props 480 px, figures 400 px wide) and web/site/src/data/model-cuts.json.
A model that is also a cutout in the asset library takes that picture and is not cut here.
Needs Python with numpy and opencv-python. The figures under TUNE were set by looking at each picture.
"""
import argparse, json, os
import cv2
import numpy as np

cv2.setNumThreads(3)
WEB = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
DATA = os.path.join(WEB, 'site', 'src', 'data')
OUT = os.path.join(WEB, 'site', 'public', 'model-cuts')
ap = argparse.ArgumentParser()
ap.add_argument('--thumbs', required=True)
ap.add_argument('--only', default='')
opt = ap.parse_args()

# fg, bg, add: parts of the picture (x0, y0, x1, y1, from 0 to 1) that are the model, are not, or are put back.
# sh, tint, ssd, least, touch, top: what counts as shadow. pix, cool: plain thresholds, for bones and thin iron.
TUNE = {
    'scp049': {"noground": 1, "top": 0.6},
    'creature': {"noground": 1, "top": 0.7, "tint": 0.09, "fg": [[0.44, 0.655, 0.49, 0.7]]},
    'victor': {"noground": 1, "top": 0.6},
    'ripper': {"noground": 1, "top": 0.6},
    'constable': {"noground": 1, "top": 0.6},
    'inspector': {"noground": 1, "top": 0.66, "tint": 0.09, "fg": [[0.42, 0.6, 0.47, 0.84], [0.575, 0.6, 0.62, 0.84]], "bg": [[0.63, 0.76, 0.7, 0.86]]},
    'woman': {"noground": 1, "top": 0.6},
    'scientist': {"noground": 1, "top": 0.6},
    'operative': {"noground": 1, "top": 0.6},
    'hazmat': {"noground": 1, "top": 0.6, "least": 0.0002, "touch": 0},
    'microwave': {"noground": 1, "noshade": 1},
    'coffee': {"noshade": 1},
    'bedroom_grate': {"noground": 1, "noshade": 1},
    'vend_drink': {"noshade": 1},
    'vend_snack': {"noshade": 1},
    'fridge': {"noshade": 1},
    'instrument_table': {"tint": 0.09, "top": 0.55, "fg": [[0.302, 0.523, 0.322, 0.756], [0.419, 0.539, 0.438, 0.622], [0.573, 0.578, 0.597, 0.853], [0.669, 0.625, 0.688, 0.781]]},
    'potbelly_stove': {"top": 0.7, "fg": [[0.375, 0.453, 0.653, 0.625]]},
    'skeleton_stand': {"pix": 1.45, "top": 0.4, "least": 5e-05, "touch": 0, "ssd": 3, "cool": [0.1, 0.8]},
    'floor_candelabra': {"pix": 1.3, "top": 0.5, "least": 5e-05, "touch": 0, "ssd": 3, "cool": [0.045, 0.2], "add": [[0.489, 0.258, 0.512, 0.711], [0.484, 0.434, 0.517, 0.466], [0.481, 0.637, 0.517, 0.669]], "noshade": 1, "edge": 0.25},
    'rack': {"noshade": 1, "bg": [[0.545, 0.8, 0.62, 0.92]]},
    'sheeted_body': {"pix": 1.7, "cool": [9, 1], "noshade": 1, "edge": 0.05},
    'torch_sconce': {"bg": [[0.4, 0.08, 0.5, 0.146]]},
    'bin': {"noshade": 1},
    'cooler': {"noshade": 1, "bg": [[0.43, 0.09, 0.56, 0.118], [0.36, 0.1, 0.4, 0.2], [0.6, 0.1, 0.65, 0.2]]},
}


def rd(n):
    return cv2.imread(os.path.join(opt.thumbs, n + '.jpg')).astype(np.float32)


def backdrop(ids):
    st=np.stack([cv2.GaussianBlur(rd(i),(0,0),2) for i in ids]); med=np.median(st,0)
    h,w=med.shape[:2]; yy,xx=np.mgrid[0:h,0:w]; x=(xx/w-.5)*2; y=(yy/h-.5)*2
    A=np.stack([x**i*y**j for i in range(7) for j in range(7-i)],-1)
    # fit where images agree: robust fit on all images with outlier rejection
    s=slice(None,None,8); a=A[s,s].reshape(-1,A.shape[-1]); obs=st[:,s,s].reshape(len(ids),-1,3)
    lo=np.median(obs,0); spread=np.median(np.abs(obs-lo),0).max(-1); ok=spread<2.0
    out=np.zeros_like(med)
    for c in range(3):
        k=ok.copy()
        for _ in range(6):
            q=np.linalg.lstsq(a[k],lo[k,c],rcond=None)[0]; r=np.abs(a@q-lo[:,c]); k=ok&(r<1.5)
        out[...,c]=A@q
    return out
def cut(n,bg):
    im=rd(n); h,w=im.shape[:2]
    sm=cv2.bilateralFilter(im,7,12,3)
    r=(sm+1)/(bg+1); rm=r.mean(-1); rs=r.max(-1)-r.min(-1)
    tint=np.abs((r-rm[...,None])/np.maximum(rm[...,None],.05)).max(-1)
    lum=im.mean(-1); mu=cv2.blur(lum,(5,5)); sd=np.sqrt(np.maximum(cv2.blur(lum**2,(5,5))-mu**2,0))
    k3=np.ones((3,3),np.uint8); k5=np.ones((5,5),np.uint8)
    def keep(x,least,op=k5):
        x=cv2.morphologyEx(x.astype(np.uint8),cv2.MORPH_OPEN,op); n_,l_,s_,_=cv2.connectedComponentsWithStats(x)
        return np.isin(l_,[i for i in range(1,n_) if s_[i,4]>least*w*h])
    P=TUNE.get(n,{})
    ground=(np.abs(rm-1)<.09)&(rs<.12)&(sd<P.get('sd',1.6))
    ground=keep(ground,.00025,k3)
    lo,hi=P.get('sh',(.22,.62))
    shade=(rm>lo)&(rm<hi)&(tint<P.get('tint',.22))&(sd<P.get('ssd',1.3))
    yy=np.mgrid[0:h,0:w][0]/h
    shade&=yy>P.get('top',.45)
    shade=keep(shade,P.get('least',.0006))
    # a shadow lies on the ground: its patch touches the ground
    n_,l_=cv2.connectedComponents(shade.astype(np.uint8)); near=cv2.dilate(ground.astype(np.uint8),np.ones((27,27),np.uint8))>0
    ok=[i for i in np.unique(l_) if i and (near&(l_==i)).sum()>P.get('touch',.06)*(l_==i).sum()**.5*8]
    shade=np.isin(l_,ok) if not P.get('noshade') else shade&False
    m=np.full((h,w),cv2.GC_PR_FGD,np.uint8)
    m[(np.abs(rm-1)<.2)&(rs<.2)]=cv2.GC_PR_BGD
    m[(rm>1.9)|((rs>.8)&(rm>.9))]=cv2.GC_FGD
    m[shade]=cv2.GC_BGD; 
    if not P.get('noground'): m[ground]=cv2.GC_BGD
    else:
        n_,l_=cv2.connectedComponents(ground.astype(np.uint8)); m[l_==1+np.argmax(np.bincount(l_.ravel())[1:])]=cv2.GC_BGD
    for x0,y0,x1,y1 in P.get('bg',[]): m[int(y0*h):int(y1*h),int(x0*w):int(x1*w)]=cv2.GC_BGD
    for x0,y0,x1,y1 in P.get('fg',[]): m[int(y0*h):int(y1*h),int(x0*w):int(x1*w)]=cv2.GC_FGD
    c=int(min(h,w)*.13); m[:c,:c]=0;m[:c,-c:]=0;m[-c:,:c]=0;m[-c:,-c:]=0
    m[:6]=0;m[-6:]=0;m[:,:6]=0;m[:,-6:]=0
    g=(np.clip((im/90.),0,1)**.6*255).astype(np.uint8)
    cv2.grabCut(g,m,None,np.zeros((1,65)),np.zeros((1,65)),4,cv2.GC_INIT_WITH_MASK)
    a=((m==1)|(m==3)).astype(np.uint8)
    if P.get('pix'):
        r0=(im+1)/(bg+1); cool=cv2.GaussianBlur(r0[...,0]-r0[...,2],(0,0),1.2)
        a=((r0.mean(-1)>P['pix'])|((cool>P['cool'][0])&(yy>P['cool'][1]))).astype(np.uint8);
        for x0,y0,x1,y1 in P.get('add',[]): a[int(y0*h):int(y1*h),int(x0*w):int(x1*w)]=1
        c=int(min(h,w)*P.get('edge',.2)); a[:,:c]=0; a[:,-c:]=0; a[:40]=0; a[-80:]=0
    a=cv2.morphologyEx(a,cv2.MORPH_CLOSE,k3)
    num,lab,st,_=cv2.connectedComponentsWithStats(a); big=st[1:,4].max()
    a=np.isin(lab,[i for i in range(1,num) if st[i,4]>max(60,big*P.get('bit',.004))]).astype(np.uint8)
    num,lab,st,_=cv2.connectedComponentsWithStats(1-a)
    for i in range(1,num):
        if st[i,4]<w*h*.00012: a[lab==i]=1
    al=cv2.GaussianBlur(a.astype(np.float32),(0,0),.9); al=np.clip((al-.42)/.45,0,1)
    # the shadow of the render, as a thin wash of ink on the paper
    sh=np.clip((.92-rm)/.4,0,1)*(cv2.dilate(shade.astype(np.uint8),np.ones((13,13),np.uint8))>0)*(tint<.5)
    sh=cv2.GaussianBlur(sh.astype(np.float32),(0,0),2.2)*.26*(1-al)
    out_a=al+sh; col=np.where(out_a[...,None]>1e-3,(im*al[...,None]+np.array([38,44,52],np.float32)*sh[...,None])/np.maximum(out_a[...,None],1e-3),im)
    return col,out_a


def load(name):
    with open(os.path.join(DATA, name), encoding='utf8') as f:
        return json.load(f)


models = load('models.json')['models']
sizes = load('asset-sizes.json')
library = {}
for a in load('assets.snapshot.json')['assets']:
    key = 'model/' + a['id']
    if a['project'] == 'SCP-049 sets' and key in sizes['cutouts']:
        library[a.get('listed', a['id'])] = key

os.makedirs(OUT, exist_ok=True)
only = [x for x in opt.only.split(',') if x]
rows = {}
for kind, width in (('character', 400), ('prop', 480)):
    ids = [m['id'] for m in models if m['kind'] == kind]
    bg = backdrop(ids)
    for m in models:
        if m['kind'] != kind:
            continue
        if m['id'] in library:
            rows[m['slug']] = {'media': 'asset-stills/' + library[m['id']], 'sizes': [s[:2] for s in sizes['stills'][library[m['id']]]]}
            continue
        file = os.path.join(OUT, m['slug'] + '.webp')
        if not only or m['id'] in only:
            im, al = cut(m['id'], bg)
            im, al = im * al[..., None], al[..., None]  # colour goes with its cover, so no dark rim comes back
            size = (width, round(im.shape[0] * width / im.shape[1]))
            q = cv2.resize(np.dstack([im, al]).astype(np.float32), size, interpolation=cv2.INTER_AREA)
            rgb = q[..., :3] / np.maximum(q[..., 3:], 1e-3)
            cv2.imwrite(file, np.dstack([np.clip(rgb, 0, 255), q[..., 3:] * 255]).round().astype(np.uint8), [cv2.IMWRITE_WEBP_QUALITY, 82])
        h, w = cv2.imread(file, -1).shape[:2]
        rows[m['slug']] = {'file': 'model-cuts/' + m['slug'] + '.webp', 'w': w, 'h': h}
order = [m['slug'] for m in models]
with open(os.path.join(DATA, 'model-cuts.json'), 'w', encoding='utf8', newline='\n') as f:
    f.write('{\n "version": 1,\n "what": "The models cut out for paper. file: in web/site/public. media: a cutout of the asset library. Made by web/scripts/cut-models.py.",\n "cuts": {\n')
    f.write(',\n'.join('  %s: %s' % (json.dumps(s), json.dumps(rows[s])) for s in order if s in rows))
    f.write('\n }\n}\n')
print(len(rows), 'models,', sum('file' in r for r in rows.values()), 'cut here,', sum('media' in r for r in rows.values()), 'from the asset library')
