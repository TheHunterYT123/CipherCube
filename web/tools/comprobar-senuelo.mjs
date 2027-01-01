/* ¿El modelo publicado de verdad no encaja? Compara el real (local) con el señuelo: node tools/comprobar-senuelo.mjs */
import { NodeIO } from '@gltf-transform/core';
import { KHRONOS_EXTENSIONS } from '@gltf-transform/extensions';
import { fileURLToPath } from 'node:url';
const W = fileURLToPath(new URL('..', import.meta.url));
const io=new NodeIO().registerExtensions(KHRONOS_EXTENSIONS);
const tris=(d,n)=>{const node=d.getRoot().listNodes().find(x=>x.getName()===n),M=node.getWorldMatrix(),o=[];for(const p of node.getMesh().listPrimitives()){const a=p.getAttribute('POSITION'),ix=p.getIndices();const g=i=>{const e=a.getElement(i,[]);return[0,1,2].map(r=>10*(M[r]*e[0]+M[4+r]*e[1]+M[8+r]*e[2]+M[12+r]))};for(let i=0;i<ix.getCount();i+=3)o.push([0,1,2].map(k=>g(ix.getScalar(i+k))))}return o};
const ins=(T,P)=>{const d=[.5773,.5211,.6287];let c=0;for(const[a,b,e]of T){const u=b.map((v,i)=>v-a[i]),v=e.map((w,i)=>w-a[i]),h=[d[1]*v[2]-d[2]*v[1],d[2]*v[0]-d[0]*v[2],d[0]*v[1]-d[1]*v[0]],D=u[0]*h[0]+u[1]*h[1]+u[2]*h[2];if(Math.abs(D)<1e-9)continue;const s=P.map((w,i)=>w-a[i]),q=(s[0]*h[0]+s[1]*h[1]+s[2]*h[2])/D;if(q<0||q>1)continue;const k=[s[1]*u[2]-s[2]*u[1],s[2]*u[0]-s[0]*u[2],s[0]*u[1]-s[1]*u[0]],w=(d[0]*k[0]+d[1]*k[1]+d[2]*k[2])/D;if(w<0||q+w>1)continue;if((v[0]*k[0]+v[1]*k[1]+v[2]*k[2])/D>0)c++}return c%2==1};
for(const f of ['ciphercube-real.local.glb','public/cubo/ciphercube.glb']){const d=await io.read(W+'/'+f),C=tris(d,'centro'),B=tris(d,'marco_6');const ext=T=>[0,1,2].map(k=>(Math.max(...T.flat().map(p=>p[k]))-Math.min(...T.flat().map(p=>p[k]))).toFixed(1)).join('x');
let n=0,hit=0,ac=0;for(let x=-35;x<=35;x+=1)for(let y=-35;y<=35;y+=1)for(let z=-8;z<=3;z+=.8){const P=[x+.013,y+.017,z+.011];if(!ins(B,P))continue;n++;if(ins(C,[P[0],P[1],P[2]+33.885]))hit++;if(Math.abs(P[0])<26&&Math.abs(P[1])<26&&P[2]>-3&&P[2]<0)ac++}
console.log(f,'centro',ext(C),'marco',ext(B),'| choque marco-cubo',hit,'de',n,'| choque acrilico',ac)}
