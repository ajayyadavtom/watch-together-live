(() => {
  const button = document.getElementById('grant-permissions-btn');
  const status = document.getElementById('permission-status');

  button.addEventListener('click', async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      status.textContent = 'This Chrome context does not support microphone and camera access.';
      return;
    }

    button.disabled = true;
    status.textContent = 'Waiting for Chrome permission…';
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      for (const track of stream.getTracks()) track.stop();
      status.textContent = 'Microphone and camera access granted. Return to the side panel and start your call.';
    } catch (error) {
      const reason = error && error.name === 'NotAllowedError'
        ? 'Chrome blocked access. Allow both devices in the prompt or Chrome site settings, then try again.'
        : error && error.name === 'NotFoundError'
          ? 'No microphone or camera was found. Connect a device and try again.'
          : error && error.message
            ? error.message
            : 'Could not access the microphone and camera.';
      status.textContent = reason;
    } finally {
      button.disabled = false;
    }
  });
})();
