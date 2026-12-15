/** PBKDF2-HMAC-SHA256, 600000 rounds. Legacy hashes migrate on successful login. */
const Password = (function () {
  const ROUNDS = 600000;
  const IV = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  function r(x,n) { return (x >>> n) | (x << (32-n)); }
  function compress(base,w,out) {
    for(let i=16;i<64;i++) {
      const a=w[i-15], b=w[i-2];
      w[i]=(w[i-16]+(r(a,7)^r(a,18)^(a>>>3))+w[i-7]+(r(b,17)^r(b,19)^(b>>>10)))|0;
    }
    let [a,b,c,d,e,f,g,h]=base;
    for(let i=0;i<64;i++) {
      const t1=(h+(r(e,6)^r(e,11)^r(e,25))+((e&f)^(~e&g))+K[i]+w[i])|0;
      const t2=((r(a,2)^r(a,13)^r(a,22))+((a&b)^(a&c)^(b&c)))|0;
      h=g;g=f;f=e;e=(d+t1)|0;d=c;c=b;b=a;a=(t1+t2)|0;
    }
    out[0]=base[0]+a;out[1]=base[1]+b;out[2]=base[2]+c;out[3]=base[3]+d;
    out[4]=base[4]+e;out[5]=base[5]+f;out[6]=base[6]+g;out[7]=base[7]+h;
  }
  function derive(password,salt,rounds) {
    // Native HMAC handles UTF-8 keys and the first variable-length message.
    let key=Utilities.newBlob(password).getBytes().map(x=>x&255);
    if(key.length>64) key=Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,key.map(x=>x>127?x-256:x)).map(x=>x&255);
    const w=new Int32Array(64), inner=new Int32Array(8), outer=new Int32Array(8), tmp=new Int32Array(8), u=new Int32Array(8), acc=new Int32Array(8);
    function pad(mask,dest) {
      w.fill(0);for(let i=0;i<64;i++) w[i>>>2]|=((key[i]||0)^mask)<<(24-(i%4)*8);
      compress(IV,w,dest);
    }
    pad(0x36,inner);pad(0x5c,outer);
    const msg=Utilities.newBlob(salt).getBytes().concat([0,0,0,1]);
    const first=Utilities.computeHmacSha256Signature(msg, key.map(x=>x>127?x-256:x));
    for(let i=0;i<32;i++) u[i>>>2]|=(first[i]&255)<<(24-(i%4)*8);
    acc.set(u);
    function block(base,input,out) {
      w.set(input,0);w[8]=0x80000000;w.fill(0,9,15);w[15]=768;compress(base,w,out);
    }
    for(let i=1;i<rounds;i++) {
      block(inner,u,tmp);block(outer,tmp,u);
      for(let j=0;j<8;j++) acc[j]^=u[j];
    }
    return Array.from(acc,x=>(x>>>0).toString(16).padStart(8,'0')).join('');
  }
  function hash(password) {
    const salt=Utilities.getUuid().replace(/-/g,'');
    return 'pbkdf2-sha256$'+ROUNDS+'$'+salt+'$'+derive(password,salt,ROUNDS);
  }
  function verify(password,stored) {
    const p=String(stored||'').split('$');
    if(p.length!==4||p[0]!=='pbkdf2-sha256'||p[1]!==String(ROUNDS)||!(/^[0-9a-f]{32}$/i.test(p[2]))||!(/^[0-9a-f]{64}$/.test(p[3]))) return false;
    return Utils.constantTimeEquals(derive(password,p[2],ROUNDS),p[3]);
  }
  return {hash,verify,derive};
})();
