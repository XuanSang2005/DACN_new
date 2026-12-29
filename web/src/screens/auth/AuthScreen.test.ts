import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Providers } from '../../api/types';
import { AuthScreen } from './AuthScreen';
import type { Mode } from './messages';

// What the sign-in and sign-up pages offer, drawn once without a browser, for what the server says it offers.

let providers: Providers;
vi.mock('./useProviders', () => ({ useProviders: () => providers }));
beforeEach(() => {
  providers = { password: true, github: true, invitation: false };
});

const page = (mode: Mode, error: string | null = null) => {
  const html = renderToStaticMarkup(createElement(AuthScreen, { mode, error, notice: null, links: { landing: '#/', login: '#/login', signup: '#/signup' }, onSignedIn: () => undefined }));
  return { html, text: html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') };
};
const LINK = 'href="/api/auth/github"';

describe('the sign-up page', () => {
  it('asks for no code, and links to GitHub, on a server that is open', () => {
    const { html, text } = page('signup');
    expect(text).not.toMatch(/invitation/i);
    expect(html).toContain(LINK);
  });

  it('asks for the invitation code first, says what it is, and sends it before it goes to GitHub', () => {
    providers.invitation = true;
    const { html, text } = page('signup', 'github-invitation');
    expect(text).toContain('Invitation code');
    expect(text).toContain('New accounts on this server are by invitation. The person who runs it gives you the code.');
    expect(text).toContain('There is no account for your GitHub user yet.');
    expect(html.indexOf('id="auth-code"')).toBeGreaterThan(0);
    expect(html.indexOf('id="auth-code"')).toBeLessThan(html.indexOf('Continue with GitHub'));
    expect(html).toContain('aria-describedby="auth-code-note"');
    // A link would lose the code, or put it into an address.
    expect(html).not.toContain(LINK);
    expect(html).toMatch(/<button type="button"(?![^>]*disabled)[^>]*><svg[^>]*>.*?<\/svg>Continue with GitHub/);
  });

  it('asks for it at once when GitHub sent somebody back for want of it, before the server has said that it does', () => {
    expect(page('signup', 'github-invitation').html).toContain('id="auth-code"');
    expect(page('signup', 'github').html).not.toContain('id="auth-code"');
  });

  it('says that GitHub is not set up, with or without a code', () => {
    for (const invitation of [false, true]) {
      providers = { password: true, github: false, invitation };
      expect(page('signup').text).toContain('GitHub sign-in is not set up on this server yet.');
    }
  });
});

it('the sign-in page asks an account that exists for no code', () => {
  providers.invitation = true;
  const { html, text } = page('login');
  expect(text).not.toMatch(/invitation/i);
  expect(html).toContain(LINK);
});
