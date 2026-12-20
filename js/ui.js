// 공통 확인 팝업 (브라우저 기본 confirm 대신 — 앱 톤에 맞춘 다크 글래스 카드)
const $ = id => document.getElementById(id);

/** ask({ title, msg, ok, danger }) → Promise<boolean> */
export function ask({ title, msg = '', ok = '확인', cancel = '취소', danger = false }) {
  const dlg = $('dialog');
  $('dlg-title').textContent = title;
  $('dlg-msg').textContent = msg;
  $('dlg-msg').hidden = !msg;
  const okBtn = $('dlg-ok'), noBtn = $('dlg-cancel');
  okBtn.textContent = ok; noBtn.textContent = cancel;
  okBtn.classList.toggle('danger', danger);
  dlg.hidden = false;
  requestAnimationFrame(() => dlg.classList.add('in'));
  return new Promise(resolve => {
    const done = v => {
      dlg.classList.remove('in');
      okBtn.onclick = noBtn.onclick = dlg.onclick = null;
      setTimeout(() => { dlg.hidden = true; }, 160);
      resolve(v);
    };
    okBtn.onclick = () => done(true);
    noBtn.onclick = () => done(false);
    dlg.onclick = e => { if (e.target === dlg) done(false); };
  });
}
