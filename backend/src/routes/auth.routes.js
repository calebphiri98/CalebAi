const express=require('express');
const auth=require('../services/auth');
const {query}=require('../services/db');
const {requireClient,CLIENT_ID_PATTERN}=require('../middleware/client');
const router=express.Router();
const fail=(res,status,message)=>res.status(status).json({success:false,message});
const attempts=new Map();
const throttle=(req,res,next)=>{const key=req.ip; const now=Date.now(); if(attempts.size>10000) for(const [k,v] of attempts) if(v.until<now)attempts.delete(k); let a=attempts.get(key);if(!a||a.until<now)a={count:0,until:now+600000};a.count++;attempts.set(key,a);if(a.count>30)return fail(res,429,'Too many sign-in attempts. Try later.');next();};
const guest=req=>{const id=req.get('x-client-id');return CLIENT_ID_PATTERN.test(id||'')?id:null;};
router.post('/register',throttle,async(req,res)=>{
 const id=guest(req), email=String(req.body.email||'').trim().toLowerCase(), name=String(req.body.name||'').trim(), password=String(req.body.password||'');
 if(!id||!name||name.length>100||email.length>254||!/^\S+@\S+\.\S+$/.test(email)||password.length<8||password.length>128)return fail(res,400,'Enter a name, valid email and password of 8–128 characters.');
 const r=await query('INSERT INTO caleb_users(id,name,email,password_hash) VALUES($1,$2,$3,$4) ON CONFLICT(email) DO NOTHING RETURNING *',[auth.randomUUID(),name,email,await auth.passwordHash(password)]);
 if(!r.rowCount)return fail(res,409,'An account already exists. Sign in instead.');
 res.json(await auth.session(r.rows[0],id));
});
router.post('/login',throttle,async(req,res)=>{
 const id=guest(req),password=String(req.body.password||'');if(!id||password.length>128)return fail(res,400,'Invalid login.');
 const r=await query('SELECT * FROM caleb_users WHERE email=$1',[String(req.body.email||'').trim().toLowerCase()]);
 if(!r.rowCount||!await auth.verify(password,r.rows[0].password_hash))return fail(res,401,'Invalid email or password.');
 res.json(await auth.session(r.rows[0],id));
});
router.get('/me',requireClient,async(req,res)=>res.json({success:true,user:req.user?auth.publicUser(req.user):null,remaining:req.user?null:await auth.guestRemaining(req.guestId),googleEnabled:!!(process.env.GOOGLE_CLIENT_ID&&process.env.GOOGLE_CLIENT_SECRET&&process.env.GOOGLE_REDIRECT_URI&&process.env.FRONTEND_URL)}));
router.post('/logout',requireClient,async(req,res)=>{if(req.user)await query('DELETE FROM caleb_sessions WHERE token_hash=$1',[auth.hash(req.get('authorization').replace(/^Bearer /i,''))]);res.json({success:true});});
// OAuth authorization-code flow. Callback stores a one-time exchange code, never the session in the URL.
router.post('/google/start',throttle,async(req,res)=>{
 const id=guest(req);if(!id||!process.env.GOOGLE_CLIENT_ID||!process.env.GOOGLE_CLIENT_SECRET||!process.env.GOOGLE_REDIRECT_URI||!process.env.FRONTEND_URL)return fail(res,503,'Google sign-in is not configured.');
 const state=auth.secret();await query("INSERT INTO caleb_oauth_states VALUES($1,$2,now()+interval '10 minutes')",[auth.hash(state),id]);
 const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');url.search=new URLSearchParams({client_id:process.env.GOOGLE_CLIENT_ID,redirect_uri:process.env.GOOGLE_REDIRECT_URI,response_type:'code',scope:'openid email profile',state,prompt:'select_account'});res.json({success:true,url:url.href});
});
router.get('/google/callback',async(req,res)=>{
 const front=new URL(process.env.FRONTEND_URL||'http://localhost:5173');
 try{
 const state=String(req.query.state||'');const s=await query('DELETE FROM caleb_oauth_states WHERE state_hash=$1 AND expires_at>now() RETURNING guest_id',[auth.hash(state)]);if(!s.rowCount||!req.query.code)throw Error('Invalid OAuth state');
 const tokenRes=await fetch('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({code:String(req.query.code),client_id:process.env.GOOGLE_CLIENT_ID,client_secret:process.env.GOOGLE_CLIENT_SECRET,redirect_uri:process.env.GOOGLE_REDIRECT_URI,grant_type:'authorization_code'}),signal:AbortSignal.timeout(20000)});const tokens=await tokenRes.json();if(!tokenRes.ok||!tokens.access_token)throw Error('Google token exchange failed');
 const infoRes=await fetch('https://openidconnect.googleapis.com/v1/userinfo',{headers:{Authorization:`Bearer ${tokens.access_token}`},signal:AbortSignal.timeout(20000)});const info=await infoRes.json();if(!infoRes.ok||!info.email_verified||!info.sub||!info.email)throw Error('Unverified Google account');
 const email=info.email.toLowerCase();let r=await query('SELECT * FROM caleb_users WHERE google_sub=$1',[info.sub]);
 if(!r.rowCount){r=await query('INSERT INTO caleb_users(id,name,email,google_sub) VALUES($1,$2,$3,$4) ON CONFLICT(email) DO NOTHING RETURNING *',[auth.randomUUID(),String(info.name||email).slice(0,100),email,info.sub]);}
 if(!r.rowCount)throw Error('Email already registered; use password sign-in');
 const code=auth.secret();await query("INSERT INTO caleb_oauth_codes(code_hash,guest_id,user_id,expires_at) VALUES($1,$2,$3,now()+interval '2 minutes')",[auth.hash(code),s.rows[0].guest_id,r.rows[0].id]);front.searchParams.set('google_code',code);
 }catch(e){console.error('Google sign-in:',e.message);front.searchParams.set('auth_error','Google sign-in failed. If you already registered with a password, use that method.');}res.redirect(front.href);
});
router.post('/google/exchange',throttle,async(req,res)=>{
 const id=guest(req);const r=await query('DELETE FROM caleb_oauth_codes WHERE code_hash=$1 AND guest_id=$2 AND expires_at>now() RETURNING user_id',[auth.hash(String(req.body.code||'')),id]);if(!r.rowCount)return fail(res,401,'Google sign-in expired. Try again.');const u=await query('SELECT * FROM caleb_users WHERE id=$1',[r.rows[0].user_id]);res.json(await auth.session(u.rows[0],id));
});
module.exports=router;
