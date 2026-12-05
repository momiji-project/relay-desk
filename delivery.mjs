export function makeMailer({apiKey,from,fetchImpl=fetch} = {}) {
  if (!apiKey || !from) return undefined;
  return async ({to,subject,text,idempotencyKey}) => {
    const headers = {Authorization:'Bearer '+apiKey,'Content-Type':'application/json'};
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const response = await fetchImpl('https://api.resend.com/emails',{
      method:'POST', headers, body:JSON.stringify({from,to:[to],subject,text}),
      redirect:'error', signal:AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error('メール送信サービスが応答しませんでした。');
  };
}
