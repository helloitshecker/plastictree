import {action, button, call, el, field, panel, row} from './ui.js';

function link(label, url) {
  const anchor = el('a', '', label);
  anchor.href = url;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  return anchor;
}

export async function integrations(back) {
  const body = panel('Discord & Last.fm', 'Loading…');
  body.classList.add('integrations');
  const connected = () => body.isConnected && body.closest('dialog').open;
  const note = text => el('small', '', text);
  const refresh = async () => show(await call('integrations'));
  let pending = false;
  function submit(label, options, style = '') {
    return button(label, '', async () => {
      if (pending) return;
      pending = true;
      body.setAttribute('aria-busy', 'true');
      try {
        show(await call('integrations', options()));
      } finally {
        pending = false;
        body.removeAttribute('aria-busy');
      }
    }, style);
  }
  function show(data) {
    if (!connected()) return;
    const id = field('Discord application ID', data.appId);
    id.inputMode = 'numeric';
    id.maxLength = 20;
    body.replaceChildren(
      row(button('Settings', 'arrow_back', back), action('Refresh status', 'refresh', refresh)),
      note('These settings apply to everyone using this music server.'),
      el('h3', '', 'Discord Rich Presence'),
      note(data.discordStatus)
    );
    if (data.discord) {
      body.append(submit('Turn off Discord', () => ({action: 'discord', enabled: false})));
    } else {
      body.append(note('Show the track, artist and progress in Discord running on the server computer.'),
        link('Create a Discord application', 'https://discord.com/developers/applications'),
        id, submit('Enable Discord', () => ({action: 'discord', enabled: true, appId: id.value}), 'primary'));
    }
    body.append(el('h3', '', 'Last.fm'));
    if (data.warning) body.append(note(data.warning));
    if (data.user) {
      body.append(note(`Signed in as ${data.user}${data.queued ? ` · ${data.queued} pending` : ''}`),
        submit(data.scrobbling ? 'Pause scrobbling' : 'Resume scrobbling',
          () => ({action: 'scrobbling', enabled: !data.scrobbling})),
        submit('Disconnect Last.fm', () => ({action: 'disconnect'})));
    } else if (!window.isSecureContext) {
      body.append(note('Open Plastic Tree on localhost or HTTPS to sign in.'));
    } else if (data.authorizing) {
      body.append(note('Approve access in Last.fm, then return here to finish signing in.'));
      if (data.url) {
        const approve = link('Open Last.fm to authorize', data.url);
        body.append(approve);
        approve.focus();
      }
      body.append(
        submit('Finish sign-in', () => ({action: 'finish'}), 'primary'),
        submit('Cancel', () => ({action: 'cancel'})));
    } else {
      if (!data.configured) {
        if (!data.warning) body.append(note('Last.fm sign-in is not configured on this server.'));
        return;
      }
      body.append(note(data.provider === 'mpris-scrobbler'
        ? 'Authorize mpris-scrobbler on Last.fm to share what you play in Plastic Tree.'
        : 'Sign in on Last.fm to share Now Playing and listening history.'),
        submit('Sign in with Last.fm', () => ({action: 'login'}), 'primary'));
    }
  }
  await refresh();
}
