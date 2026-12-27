// Safari needs the server to send a video in parts. If that fails, fetch the whole file and play it from memory.
const video = document.querySelector("video");
video.addEventListener("error", async () => {
  const response = await fetch("video.mp4");
  if (!response.ok) return;
  video.src = URL.createObjectURL(await response.blob());
  video.play().catch(() => {}); // some browsers want a second tap
}, { once: true });
