import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import type { SshConnectionProfile, SshKeyMeta } from 'tsmax-core';
import { ConnectModal } from '../src/components/ConnectModal';
import { SshKeyManagerModal } from '../src/components/SshKeyManagerModal';

const sampleKeys: SshKeyMeta[] = [
  {
    id: 'key-ed-1',
    name: 'Personal Ed25519',
    algorithm: 'ed25519',
    publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITest alice@tsmax',
    fingerprint: 'SHA256:abcdef123456',
    hasPassphrase: false,
    createdAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'key-rsa-2',
    name: 'Protected RSA',
    algorithm: 'rsa4096',
    publicKey: 'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAACAQTest bob@tsmax',
    fingerprint: 'SHA256:rsa987654321',
    hasPassphrase: true,
    createdAt: '2026-01-02T00:00:00Z',
  },
];

const sampleProfiles: SshConnectionProfile[] = [
  {
    id: 'prof-pwd',
    name: 'Bastion Password',
    host: '100.64.0.40',
    port: 22,
    username: 'admin',
    authMode: 'password',
    hasSavedPassword: false,
    keepaliveIntervalSec: 15,
    autoReconnect: true,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'prof-key',
    name: 'Protected Key Box',
    host: '100.64.0.50',
    port: 2222,
    username: 'deploy',
    authMode: 'key',
    keyId: 'key-rsa-2',
    keepaliveIntervalSec: 30,
    autoReconnect: true,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
];

describe('ConnectModal', () => {
  it('supports switching auth modes (tailscale, password, key, auto) and submitting config', async () => {
    const onConnect = jest.fn(async () => {});
    const onSaveProfile = jest.fn(async () => sampleProfiles);
    const onDeleteProfile = jest.fn(async () => []);
    const onClose = jest.fn();

    const { getByTestId, queryByTestId } = await render(
      <ConnectModal
        visible
        sshKeys={sampleKeys}
        profiles={[]}
        defaultUsername="root"
        defaultKeepaliveSec={15}
        defaultAutoReconnect
        onClose={onClose}
        onConnect={onConnect}
        onSaveProfile={onSaveProfile}
        onDeleteProfile={onDeleteProfile}
      />,
    );

    // Default tailscale mode hides password input
    expect(queryByTestId('connect-password-input')).toBeNull();

    // Switch to password mode
    await fireEvent.press(getByTestId('auth-mode-password'));
    expect(getByTestId('connect-password-input')).toBeTruthy();

    // Switch to key mode -> shows key picker and passphrase input when protected key selected
    await fireEvent.press(getByTestId('auth-mode-key'));
    await fireEvent.press(getByTestId('select-key-key-rsa-2'));
    expect(getByTestId('connect-passphrase-input')).toBeTruthy();

    // Switch to auto mode -> shows both key picker and optional password fallback
    await fireEvent.press(getByTestId('auth-mode-auto'));
    expect(getByTestId('connect-password-input')).toBeTruthy();
    expect(getByTestId('select-key-key-ed-1')).toBeTruthy();

    await fireEvent.changeText(getByTestId('connect-host-input'), 'node1.ts.net');
    await fireEvent.changeText(getByTestId('connect-username-input'), 'ops');
    await fireEvent.press(getByTestId('select-key-key-ed-1'));
    await fireEvent.press(getByTestId('connect-submit-btn'));

    await waitFor(() => {
      expect(onConnect).toHaveBeenCalledWith(
        expect.objectContaining({
          host: 'node1.ts.net',
          port: 22,
          username: 'ops',
          authMode: 'auto',
          keyId: 'key-ed-1',
        }),
        'ops@node1.ts.net',
      );
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('prompts for password when launching a saved password profile without saved secret', async () => {
    const onConnect = jest.fn(async () => {});
    const { getByTestId } = await render(
      <ConnectModal
        visible
        sshKeys={sampleKeys}
        profiles={sampleProfiles}
        defaultUsername="root"
        defaultKeepaliveSec={15}
        defaultAutoReconnect
        onClose={jest.fn()}
        onConnect={onConnect}
        onSaveProfile={jest.fn(async () => [])}
        onDeleteProfile={jest.fn(async () => [])}
      />,
    );

    await fireEvent.press(getByTestId('launch-profile-prof-pwd'));
    expect(getByTestId('profile-secret-prompt')).toBeTruthy();
    expect(onConnect).not.toHaveBeenCalled();

    await fireEvent.changeText(getByTestId('prompt-secret-input'), 's3cr3t-pwd');
    await fireEvent.press(getByTestId('prompt-secret-submit'));

    await waitFor(() => {
      expect(onConnect).toHaveBeenCalledWith(
        expect.objectContaining({
          profileId: 'prof-pwd',
          host: '100.64.0.40',
          authMode: 'password',
          password: 's3cr3t-pwd',
        }),
        'Bastion Password',
      );
    });
  });

  it('prompts for key passphrase when launching a saved profile using a protected key', async () => {
    const onConnect = jest.fn(async () => {});
    const { getByTestId } = await render(
      <ConnectModal
        visible
        sshKeys={sampleKeys}
        profiles={sampleProfiles}
        defaultUsername="root"
        defaultKeepaliveSec={15}
        defaultAutoReconnect
        onClose={jest.fn()}
        onConnect={onConnect}
        onSaveProfile={jest.fn(async () => [])}
        onDeleteProfile={jest.fn(async () => [])}
      />,
    );

    await fireEvent.press(getByTestId('launch-profile-prof-key'));
    expect(getByTestId('profile-secret-prompt')).toBeTruthy();

    await fireEvent.changeText(getByTestId('prompt-secret-input'), 'my-passphrase');
    await fireEvent.press(getByTestId('prompt-secret-submit'));

    await waitFor(() => {
      expect(onConnect).toHaveBeenCalledWith(
        expect.objectContaining({
          profileId: 'prof-key',
          host: '100.64.0.50',
          port: 2222,
          authMode: 'key',
          keyId: 'key-rsa-2',
          keyPassphrase: 'my-passphrase',
        }),
        'Protected Key Box',
      );
    });
  });
});

describe('SshKeyManagerModal', () => {
  it('generates Ed25519 and RSA-4096 keys, validates PEM import, and deletes keys', async () => {
    const onGenerateKey = jest.fn(async (alg, name) => ({
      id: `new-${alg}`,
      name,
      algorithm: alg,
      publicKey: 'ssh-ed25519 AAAA...',
      fingerprint: 'SHA256:gen123',
      hasPassphrase: false,
      createdAt: '2026-01-03T00:00:00Z',
    }));
    const onImportKey = jest.fn(async (_pem, _pass, name) => ({
      id: 'imp-1',
      name,
      algorithm: 'ed25519' as const,
      publicKey: 'ssh-ed25519 AAAA...',
      fingerprint: 'SHA256:imp123',
      hasPassphrase: true,
      createdAt: '2026-01-03T00:00:00Z',
    }));
    const onDeleteKey = jest.fn(async () => {});

    const { getByTestId, getByText } = await render(
      <SshKeyManagerModal
        visible
        keys={sampleKeys}
        onClose={jest.fn()}
        onGenerateKey={onGenerateKey}
        onImportKey={onImportKey}
        onDeleteKey={onDeleteKey}
      />,
    );

    // Delete existing key
    await fireEvent.press(getByTestId('delete-key-key-ed-1'));
    expect(onDeleteKey).toHaveBeenCalledWith('key-ed-1');

    // Generate RSA-4096 key
    await fireEvent.press(getByTestId('key-tab-generate'));
    await fireEvent.press(getByTestId('algo-rsa4096'));
    await fireEvent.changeText(getByTestId('gen-key-name-input'), 'Backup RSA');
    await fireEvent.changeText(getByTestId('gen-key-passphrase-input'), 'pass123');
    await fireEvent.press(getByTestId('gen-key-submit-btn'));

    await waitFor(() => {
      expect(onGenerateKey).toHaveBeenCalledWith('rsa4096', 'Backup RSA', 'pass123');
    });

    // Import validation rejects invalid PEM without calling native
    await fireEvent.press(getByTestId('key-tab-import'));
    await fireEvent.changeText(getByTestId('import-key-name-input'), 'Bad Key');
    await fireEvent.changeText(getByTestId('import-key-pem-input'), 'not-a-valid-key');
    await fireEvent.press(getByTestId('import-key-submit-btn'));

    expect(getByText(/Paste a valid PEM or OpenSSH private key block/i)).toBeTruthy();
    expect(onImportKey).not.toHaveBeenCalled();

    // Valid PEM block calls onImportKey
    const validPem = '-----BEGIN OPENSSH PRIVATE KEY-----\nabcd\n-----END OPENSSH PRIVATE KEY-----';
    await fireEvent.changeText(getByTestId('import-key-pem-input'), validPem);
    await fireEvent.changeText(getByTestId('import-key-passphrase-input'), 'imp-pass');
    await fireEvent.press(getByTestId('import-key-submit-btn'));

    await waitFor(() => {
      expect(onImportKey).toHaveBeenCalledWith(validPem, 'imp-pass', 'Bad Key');
    });
  });

  it('imports an SSH key from a picked file and auto-fills key name and PEM block', async () => {
    const filePem =
      '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmU=\n-----END OPENSSH PRIVATE KEY-----';
    const onImportKey = jest.fn(async (_pem, _pass, name) => ({
      id: 'imp-file-1',
      name,
      algorithm: 'ed25519' as const,
      publicKey: 'ssh-ed25519 AAAA...',
      fingerprint: 'SHA256:file123',
      hasPassphrase: false,
      createdAt: '2026-01-04T00:00:00Z',
    }));
    const onPickKeyFile = jest
      .fn()
      .mockResolvedValueOnce({
        uri: 'content://test/id_ed25519.pub',
        name: 'id_ed25519.pub',
        content: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITest user@host',
      })
      .mockResolvedValueOnce({
        uri: 'content://test/prod-server.pem',
        name: 'prod-server.pem',
        content: `\n${filePem}\n`,
      });

    const { getByTestId, getByText } = await render(
      <SshKeyManagerModal
        visible
        keys={sampleKeys}
        onClose={jest.fn()}
        onGenerateKey={jest.fn()}
        onImportKey={onImportKey}
        onDeleteKey={jest.fn()}
        onPickKeyFile={onPickKeyFile}
      />,
    );

    await fireEvent.press(getByTestId('key-tab-import'));

    // First pick is a .pub file -> shows helpful error and does not fill form
    await fireEvent.press(getByTestId('import-key-pick-file-btn'));
    await waitFor(() => {
      expect(getByText(/looks like a public key/i)).toBeTruthy();
    });

    // Second pick is a valid private key file -> auto-fills name & PEM
    await fireEvent.press(getByTestId('import-key-pick-file-btn'));
    await waitFor(() => {
      expect(getByTestId('import-key-name-input').props.value).toBe('prod-server');
      expect(getByTestId('import-key-pem-input').props.value).toBe(filePem);
      expect(getByTestId('import-key-file-badge')).toBeTruthy();
    });

    await fireEvent.press(getByTestId('import-key-submit-btn'));
    await waitFor(() => {
      expect(onImportKey).toHaveBeenCalledWith(filePem, '', 'prod-server');
    });
  });
});
