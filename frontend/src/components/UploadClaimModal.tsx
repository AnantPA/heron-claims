import { Alert, Button, FileInput, Group, Modal, Stack, Text } from '@mantine/core';
import { IconFileTypePdf } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import { CLAIM_UPLOAD_FIELD, LIMITS, type ClaimDetail } from '../api/types';
import { errorMessage } from '../lib/errors';

/** Server refusals that are about the file itself, so the same file can't simply be sent again. */
const FILE_PROBLEMS = new Set(['unsupported_file_type', 'file_too_large', 'empty_file']);

export function UploadClaimModal({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  // A problem with the chosen file blocks the upload until another file is picked; a failed upload
  // (network, server) is shown but the same file can be sent again.
  const [fileError, setFileError] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const error = fileError ?? uploadError;

  function pick(f: File | null) {
    setFileError(null);
    setUploadError(null);
    setFile(f);
    if (!f) return;
    if (f.type && f.type !== 'application/pdf') setFileError('Only PDF claim forms are accepted.');
    else if (f.size > LIMITS.claimFormMaxBytes) setFileError('The claim form must be 10 MB or smaller.');
    else if (f.size === 0) setFileError('That file is empty.');
  }

  async function upload() {
    if (!file || fileError) return;
    setBusy(true);
    setUploadError(null);
    try {
      const form = new FormData();
      form.append(CLAIM_UPLOAD_FIELD, file);
      const claim = await api<ClaimDetail>('/claims', { method: 'POST', form });
      await qc.invalidateQueries({ queryKey: ['claims'] });
      close();
      navigate(`/claims/${claim.id}`);
    } catch (e) {
      // The server read the file and refused it: sending the same file again can't work.
      if (e instanceof ApiError && FILE_PROBLEMS.has(e.code)) setFileError(errorMessage(e));
      else setUploadError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function close() {
    setFile(null);
    setFileError(null);
    setUploadError(null);
    onClose();
  }

  return (
    <Modal opened={opened} onClose={close} title="Upload a claim form" size="md">
      <Stack>
        <Text size="sm" c="dimmed">
          The claim is created as Reported, timed from now. Heron reads the form in the background; you can check and correct the values on the claim page.
        </Text>
        <FileInput
          label="Claim form"
          description="PDF, up to 10 MB"
          placeholder="Choose a PDF"
          accept="application/pdf,.pdf"
          leftSection={<IconFileTypePdf size={16} />}
          value={file}
          onChange={pick}
          clearable
        />
        {error && <Alert color="brick">{error}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={close}>Cancel</Button>
          <Button onClick={upload} loading={busy} disabled={!file || !!fileError}>{uploadError ? 'Try again' : 'Upload and create claim'}</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
