export const notificationSender = 'notifications@notify.towanote.gurank.org';

export function makeCloudflareMailer(binding) {
  if (typeof binding?.send!=='function') return undefined;
  return async ({to,subject,text}) => {
    const result=await binding.send({from:{email:notificationSender,name:'TowaNote'},to,subject,text});
    if (!result?.messageId) throw new Error('メール送信を確認できませんでした。');
    return result;
  };
}

export function makeMailer({apiKey,from,fetchImpl=fetch} = {}) {
  if (!apiKey || !from) return undefined;
  return async ({to,subject,text,idempotencyKey}) => {
    const headers = {Authorization:'Bearer '+apiKey,'Content-Type':'application/json'};
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const response = await fetchImpl('https://api.resend.com/emails',{
      method:'POST', headers, body:JSON.stringify({from,to:[to],subject,text}),
      redirect:'manual', signal:AbortSignal.timeout(8000)
    });
    if (!response.ok) {
      await response.body?.cancel().catch(()=>{});
      const error=new Error('メール送信サービスが応答しませんでした。');
      error.confirmedNotSent=response.status>=400 && response.status<500 && ![408,409].includes(response.status);
      throw error;
    }
  };
}
