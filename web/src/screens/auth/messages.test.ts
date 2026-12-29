import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/client';
import { missing, queryMessage, refusalOf } from './messages';

describe('queryMessage', () => {
  it('explains a failed GitHub sign-in', () => {
    expect(queryMessage('github')).toBe('GitHub sign-in failed. Try again or use email and password.');
  });
  it('sends the owner of a password account to the form below', () => {
    expect(queryMessage('github-email')).toBe('An account with the email of your GitHub account already exists. Sign in with its email and password.');
  });
  it('asks somebody without an account for the code before they go to GitHub again', () => {
    expect(queryMessage('github-invitation')).toBe('There is no account for your GitHub user yet. Enter the invitation code below, then continue with GitHub.');
  });
  it('says nothing without an error, and something general for an unknown one', () => {
    expect(queryMessage(null)).toBeNull();
    expect(queryMessage('')).toBeNull();
    expect(queryMessage('other')).toBe('Sign-in failed. Try again.');
  });
});

describe('refusalOf', () => {
  it('puts a 400 under the field the server blamed', () => {
    expect(refusalOf(new ApiError('Password too short', 400, 'password'))).toEqual({ field: 'password', message: 'Password too short' });
  });
  it('puts a wrong invitation code under its field, and too many of them on the form', () => {
    expect(refusalOf(new ApiError('This is not the invitation code of this server.', 400, 'code'))).toEqual({ field: 'code', message: 'This is not the invitation code of this server.' });
    expect(refusalOf(new ApiError('Too many wrong invitation codes. Try again in 15 minutes.', 429))).toEqual({ field: null, message: 'Too many wrong invitation codes. Try again in 15 minutes.' });
  });
  it('keeps a 400 on the form when the field is missing or unknown', () => {
    expect(refusalOf(new ApiError('Bad request', 400))).toEqual({ field: null, message: 'Bad request' });
    expect(refusalOf(new ApiError('Bad', 400, 'avatar'))).toEqual({ field: null, message: 'Bad' });
  });
  it('shows the server message for 401, 409 and 429, never under a field', () => {
    expect(refusalOf(new ApiError('Wrong email or password', 401, 'email'))).toEqual({ field: null, message: 'Wrong email or password' });
    expect(refusalOf(new ApiError('Email taken', 409)).message).toBe('Email taken');
    expect(refusalOf(new ApiError('Slow down', 429)).message).toBe('Slow down');
  });
  it('falls back to its own words when the server sent none', () => {
    expect(refusalOf(new ApiError('HTTP 429', 429)).message).toBe('Too many attempts. Wait a minute and try again.');
    expect(refusalOf(new ApiError('', 409)).message).toMatch(/already exists/);
    expect(refusalOf(new ApiError('HTTP 502', 502)).message).toBe('The server answered 502. Try again.');
  });
  it('says the server cannot be reached when fetch itself failed', () => {
    expect(refusalOf(new TypeError('Failed to fetch'))).toEqual({ field: null, message: 'Could not reach the server. Check the connection and try again.' });
  });
});

describe('missing', () => {
  it('asks for the email first, then the password', () => {
    expect(missing('login', { email: ' ', password: 'x' })?.field).toBe('email');
    expect(missing('login', { email: 'a@b.c', password: '' })).toEqual({ field: 'password', message: 'Enter your password.' });
    expect(missing('signup', { email: 'a@b.c', password: '' })?.message).toBe('Choose a password.');
    expect(missing('signup', { email: 'a@b.c', password: 'secret' })).toBeNull();
  });
  it('asks for the invitation code before both, only where one is asked for', () => {
    expect(missing('signup', { code: ' ', email: '', password: '' })).toEqual({ field: 'code', message: 'Enter the invitation code.' });
    expect(missing('signup', { code: 'x', email: '', password: '' })?.field).toBe('email');
    expect(missing('signup', { code: 'x', email: 'a@b.c', password: 'secret' })).toBeNull();
  });
});
