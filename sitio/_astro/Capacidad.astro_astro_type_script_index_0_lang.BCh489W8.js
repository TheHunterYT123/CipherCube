import{i,r,t}from"./crypto.CI3M8XGo.js";import{i as e,n,r as a,t as o}from"./mosaico.BYxfPpWV.js";var s={codigos:`Correo principal
4821-9037  7719-2046  3358-6102  9904-1187
6642-5390  1275-8863  5081-4429  2936-7705

Banco
8H2K-QP4M  T7XC-93VN  LW5R-6DJA  M3ZB-Y8EF

Gestor de contraseñas
A3-9F2KD7-Q8MXPL-4TZ6W-C2HNV-7RJBE-5YGUS`,cuentas:Array.from({length:12},(i,r)=>{let t=[`correo`,`banco`,`nube`,`fotos`,`trabajo`,`escuela`,`tienda`,`seguro`,`luz`,`teléfono`,`música`,`router`][r],e=[`Lirio7!cobre`,`Tren#48niebla`,`Pino_rojo92`,`Faro*azul31`,`Mesa+trigo05`,`Nube=sal77`,`Roca?menta64`,`Vela%gris18`,`Arco&limon83`,`Duna$uva29`,`Lago~cedro50`,`Hilo^coral46`][r];return`${t}: ana.r${r+1} / ${e}`}).join(`
`),carta:`Querida Inés:

Si estás leyendo esto es porque encontraste el cubo y recordaste la frase que repetíamos en la cocina de la abuela. Sabía que lo lograrías.

En el cajón de abajo de mi escritorio hay un sobre con las escrituras y la lista de los recibos que siguen a mi nombre. La llave pequeña abre la caja del clóset. Ahí está lo demás.

No corras. Nada de eso es urgente. Lo único urgente es que sepas que cada tarde que pasamos arreglando el jardín valió más que todo lo que hay en esa caja.

Cuida las bugambilias.

Tu papá`};(function(c){let l=i=>c.querySelector(i),u=l(`textarea`),d=l(`.doble`),f=l(`canvas`),p=f.getContext(`2d`),m=n(e.cifrado),h=f.width,g=h*h,_=0,v=0,y=0,b=0;function x(i){let r=Math.round(Math.min(1,i)*g),t=document.documentElement.dataset.theme===`dark`;for(let i=0;i<g;i++)p.fillStyle=i<r?o[a(m,i)]:(i+Math.floor(i/h))%2?t?`#2c2f37`:`#d9dce2`:t?`#272a31`:`#e0e3e8`,p.fillRect(i%h,Math.floor(i/h),1,1)}function S(){y=0,_+=(v-_)*.2,(Math.abs(v-_)<.002||matchMedia(`(prefers-reduced-motion: reduce)`).matches)&&(_=v),x(_),_!==v&&(y=requestAnimationFrame(S))}async function C(){let e=++b,n=r(t.mini.grid,void 0,d.checked),a=u.value?(await i(u.value)).bytes.length:0;e===b&&(l(`.lectura strong`).textContent=a,l(`.lectura span`).textContent=`de ${n} bytes`,c.classList.toggle(`pasado`,a>n),l(`.veredicto`).textContent=a?a>n?`No cabe por ${a-n} bytes. Acórtalo${d.checked?` o usa una sola frase`:` o repártelo en dos cubos`}.`:`Cabe. Tu texto tiene ${u.value.length} caracteres y ocupa el ${Math.max(1,Math.round(a/n*100))} % del espacio.`:`Empieza a escribir y mira cómo se llena.`,v=a/n,y||=requestAnimationFrame(S))}u.addEventListener(`input`,C),d.addEventListener(`change`,C),c.querySelectorAll(`[data-ejemplo]`).forEach(i=>i.addEventListener(`click`,()=>{u.value=s[i.dataset.ejemplo],C()})),document.addEventListener(`tema`,()=>x(_)),u.value=s.codigos,x(0),new IntersectionObserver((i,r)=>{i.some(i=>i.isIntersecting)&&(r.disconnect(),C())},{threshold:.3}).observe(f)})(document.querySelector(`#capacidad`));