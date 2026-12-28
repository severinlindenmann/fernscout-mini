// Vehicle icons for the trip films: solid white shapes with a dark outline, in the clean style of option C (TripTrail).
// Seen from above and turned along the route: plane, car, train, boat. The motorbike is seen from the side
// (from above it reads as a stick) and is mirrored when it goes left.
const INK = '#1d2633';
const VEHICLES = {
  plane: { top: true, svg: `<svg viewBox="0 0 48 48">
    <path d="M24 2.5c1.7 0 2.7 1.9 2.7 4.2v10.6l16.3 9.4v4l-16.3-4.8v9.6l4.8 3.5v3.1L24 40.3l-7.5 1.8v-3.1l4.8-3.5v-9.6L5 30.7v-4l16.3-9.4V6.7c0-2.3 1-4.2 2.7-4.2z"
      fill="#fff" stroke="${INK}" stroke-width="1.4" stroke-linejoin="round"/>
    <rect x="12.2" y="21.6" width="3" height="5.4" rx="1.4" fill="#cfd8e3" stroke="${INK}" stroke-width=".9"/>
    <rect x="32.8" y="21.6" width="3" height="5.4" rx="1.4" fill="#cfd8e3" stroke="${INK}" stroke-width=".9"/>
    <path d="M22.4 7.2h3.2" stroke="${INK}" stroke-width="1.6" stroke-linecap="round"/></svg>` },
  car: { top: true, svg: `<svg viewBox="0 0 48 48">
    <rect x="10" y="16.5" width="4" height="4.6" rx="2" fill="#fff" stroke="${INK}" stroke-width="1.2"/>
    <rect x="34" y="16.5" width="4" height="4.6" rx="2" fill="#fff" stroke="${INK}" stroke-width="1.2"/>
    <rect x="13" y="3.5" width="22" height="41" rx="8.5" fill="#fff" stroke="${INK}" stroke-width="1.5"/>
    <path d="M15.8 16.2Q24 11.8 32.2 16.2L30.4 22.4H17.6Z" fill="#2c3e55"/>
    <rect x="17.6" y="23.6" width="12.8" height="9.6" rx="2" fill="#e6ecf2"/>
    <path d="M17.4 34.4H30.6L31.6 38.6Q24 41.4 16.4 38.6Z" fill="#2c3e55"/>
    <rect x="15.6" y="5.4" width="4.4" height="2.6" rx="1.2" fill="#ffcf3f"/><rect x="28" y="5.4" width="4.4" height="2.6" rx="1.2" fill="#ffcf3f"/>
    <rect x="15.4" y="41.2" width="4" height="1.8" rx=".9" fill="#ff4d4d"/><rect x="28.6" y="41.2" width="4" height="1.8" rx=".9" fill="#ff4d4d"/></svg>` },
  train: { top: true, svg: `<svg viewBox="0 0 48 48">
    <path d="M17 24V8.5Q17 2 24 2T31 8.5V24Z" fill="#fff" stroke="${INK}" stroke-width="1.4" stroke-linejoin="round"/>
    <path d="M19.6 8.8Q24 4.4 28.4 8.8V11.4H19.6Z" fill="#2c3e55"/>
    <rect x="17" y="25.5" width="14" height="20.5" rx="2.4" fill="#fff" stroke="${INK}" stroke-width="1.4"/>
    <path d="M24 13.5V22M24 28V43.5" stroke="#ff5a36" stroke-width="2.6" stroke-linecap="round"/>
    <path d="M20.2 15v6M27.8 15v6M20.2 28.5v14M27.8 28.5v14" stroke="#9fb0c3" stroke-width="1.3" stroke-linecap="round"/></svg>` },
  boat: { top: true, svg: `<svg viewBox="0 0 48 48">
    <path d="M17 40L9 47.5M31 40L39 47.5" stroke="#fff" stroke-width="2.2" stroke-linecap="round" opacity=".75"/>
    <path d="M24 2.5C31.5 10.5 33.5 19.5 33.5 29.5V39.5Q24 44.5 14.5 39.5V29.5C14.5 19.5 16.5 10.5 24 2.5Z" fill="#fff" stroke="${INK}" stroke-width="1.4" stroke-linejoin="round"/>
    <path d="M24 7.5C29 13.5 30.3 20.5 30.3 28.8V37.6Q24 40.6 17.7 37.6V28.8C17.7 20.5 19 13.5 24 7.5Z" fill="#d9c49a"/>
    <rect x="19.6" y="21" width="8.8" height="11" rx="2.2" fill="#fff" stroke="${INK}" stroke-width="1.1"/>
    <rect x="21" y="22.6" width="6" height="2.6" rx="1" fill="#2c3e55"/>
    <path d="M24 9.5V35" stroke="${INK}" stroke-width="1.2" stroke-linecap="round" opacity=".35"/></svg>` },
  moto: { top: false, svg: `<svg viewBox="0 0 48 48">
    <circle cx="11" cy="35" r="7" fill="${INK}"/><circle cx="11" cy="35" r="3" fill="#cfd8e3"/>
    <circle cx="37.5" cy="35" r="7" fill="${INK}"/><circle cx="37.5" cy="35" r="3" fill="#cfd8e3"/>
    <path d="M11 35L17.5 25.5H29L33.5 18.5H36.5L37.5 35" fill="none" stroke="${INK}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>
    <path d="M14.5 26.5Q15.5 21 22 20.5H31.5L28.6 27.8Q24 31.8 18.2 31Q14.2 30.5 14.5 26.5Z" fill="#fff" stroke="${INK}" stroke-width="1.4" stroke-linejoin="round"/>
    <path d="M17 20.6L19.5 18.8H27L28.2 20.6Z" fill="${INK}"/>
    <path d="M33.2 18.5L31.6 13.2H35.8" fill="none" stroke="${INK}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M36.4 21.4L39.6 22.6" stroke="#ffcf3f" stroke-width="2.4" stroke-linecap="round"/>
    <circle cx="23.4" cy="9.6" r="4.6" fill="#ff5a36" stroke="${INK}" stroke-width="1.2"/>
    <path d="M25.4 8.3h2.9v2.6h-2.4" fill="#2c3e55"/>
    <path d="M24.5 21L28.6 26.4L25.6 30.4" fill="none" stroke="#4a6fa5" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M22.4 14.2Q21 18 22.6 20.4L28.8 20.4Q30.6 16.6 32.6 14.8" fill="#4a6fa5" stroke="${INK}" stroke-width="1.2" stroke-linejoin="round"/>
    <path d="M27 15.6L32.2 14.4" stroke="#4a6fa5" stroke-width="2.6" stroke-linecap="round"/></svg>` },
};
// walking and skiing are seen from the side (a walk used to show the car: PER-278)
VEHICLES.foot = { top: false, svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><g transform="rotate(22 23 25)"><path d="M23 25V39" stroke="#1d2633" stroke-width="7.08" stroke-linecap="round"/><path d="M23 25V39" stroke="#fff" stroke-width="4.2" stroke-linecap="round"/></g><g transform="rotate(-28 23 15.5)"><path d="M23 15.5V25.5" stroke="#1d2633" stroke-width="6.28" stroke-linecap="round"/><path d="M23 15.5V25.5" stroke="#fff" stroke-width="3.4" stroke-linecap="round"/></g><rect x="14.5" y="13.5" width="7" height="11" rx="2.4" fill="#ff5a36" stroke="#1d2633" stroke-width="1.4"/><path d="M23.4 15V25" stroke="#1d2633" stroke-width="9.88" stroke-linecap="round"/><path d="M23.4 15V25" stroke="#fff" stroke-width="7" stroke-linecap="round"/><circle cx="24.6" cy="7.4" r="4.6" fill="#fff" stroke="#1d2633" stroke-width="1.8"/><g transform="rotate(-22 23 25)"><path d="M23 25V39" stroke="#1d2633" stroke-width="7.08" stroke-linecap="round"/><path d="M23 25V39" stroke="#fff" stroke-width="4.2" stroke-linecap="round"/></g><g transform="rotate(28 23 15.5)"><path d="M23 15.5V25.5" stroke="#1d2633" stroke-width="6.28" stroke-linecap="round"/><path d="M23 15.5V25.5" stroke="#fff" stroke-width="3.4" stroke-linecap="round"/></g></svg>` };
VEHICLES.ski = { top: false, svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><path d="M5 41.5L41 37.5Q45 37 45.6 34.4" fill="none" stroke="#1d2633" stroke-width="4.4" stroke-linecap="round"/><path d="M5 41.5L41 37.5Q45 37 45.6 34.4" fill="none" stroke="#e8473c" stroke-width="2.2" stroke-linecap="round"/><path d="M14 21L9 40M33 22L37 38" stroke="#1d2633" stroke-width="1.8" stroke-linecap="round"/><path d="M17 39.5L21.5 30L17.5 23.5M27 38.5L26 29.5L21 23.5" fill="none" stroke="#1d2633" stroke-width="6.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M17 39.5L21.5 30L17.5 23.5M27 38.5L26 29.5L21 23.5" fill="none" stroke="#4a6fa5" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M15.5 25L22 12.5L29.5 15L24.5 26Z" fill="#fff" stroke="#1d2633" stroke-width="1.5" stroke-linejoin="round"/><path d="M21 15.5L14 21M27.5 16.5L33 22" stroke="#1d2633" stroke-width="4.6" stroke-linecap="round"/><path d="M21 15.5L14 21M27.5 16.5L33 22" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/><circle cx="27" cy="8.5" r="4.6" fill="#ffd9b8" stroke="#1d2633" stroke-width="1.5"/><path d="M22.6 7.6Q23 3.4 27.4 3.6Q31.4 4 31.4 8Z" fill="#e8473c" stroke="#1d2633" stroke-width="1.2" stroke-linejoin="round"/><rect x="25.5" y="7.4" width="6.4" height="2.6" rx="1.3" fill="#1d2633"/></svg>` };
// bus and taxi: from above like the car, for legs without a hire car (Severin, PER-278)
VEHICLES.bus = { top: true, svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect x="10.6" y="4.6" width="2.8" height="3.6" rx="1.2" fill="#fff" stroke="#1d2633" stroke-width="1.1"/><rect x="34.6" y="4.6" width="2.8" height="3.6" rx="1.2" fill="#fff" stroke="#1d2633" stroke-width="1.1"/><rect x="13.4" y="1.5" width="21.2" height="45" rx="4.4" fill="#fff" stroke="#1d2633" stroke-width="1.7"/><path d="M15.6 3.6H32.4V8.4Q24 10 15.6 8.4Z" fill="#2c3e55"/><path d="M15.9 12V43.4M32.1 12V43.4" stroke="#2c3e55" stroke-width="1.7" stroke-dasharray="4.6 1.6"/><rect x="19" y="13.6" width="10" height="7.4" rx="1.6" fill="#e6ecf2" stroke="#1d2633" stroke-width=".9"/><rect x="18.4" y="24" width="11.2" height="3.2" rx="1" fill="#ff5a36"/><rect x="19" y="30.4" width="10" height="7.4" rx="1.6" fill="#e6ecf2" stroke="#1d2633" stroke-width=".9"/><rect x="15.8" y="2.2" width="3.6" height="1.5" rx=".7" fill="#ffcf3f"/><rect x="28.6" y="2.2" width="3.6" height="1.5" rx=".7" fill="#ffcf3f"/><rect x="15.8" y="44.1" width="3.6" height="1.6" rx=".8" fill="#ff4d4d"/><rect x="28.6" y="44.1" width="3.6" height="1.6" rx=".8" fill="#ff4d4d"/></svg>` };
VEHICLES.taxi = { top: true, svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect x="10" y="16.5" width="4" height="4.6" rx="2" fill="#ffc61a" stroke="#1d2633" stroke-width="1.3"/><rect x="34" y="16.5" width="4" height="4.6" rx="2" fill="#ffc61a" stroke="#1d2633" stroke-width="1.3"/><rect x="13" y="3.5" width="22" height="41" rx="8.5" fill="#ffc61a" stroke="#1d2633" stroke-width="1.8"/><path d="M15.8 16.2Q24 11.8 32.2 16.2L30.4 22.4H17.6Z" fill="#2c3e55"/><rect x="17.6" y="23.6" width="12.8" height="9.6" rx="2" fill="#ffd95c"/><rect x="18.6" y="26.2" width="10.8" height="4.4" rx="1.3" fill="#fff" stroke="#1d2633" stroke-width="1"/><path d="M20 28.4H28" stroke="#1d2633" stroke-width="1.5" stroke-dasharray="1.33 1.33"/><path d="M17.4 34.4H30.6L31.6 38.6Q24 41.4 16.4 38.6Z" fill="#2c3e55"/><rect x="15.6" y="5.4" width="4.4" height="2.6" rx="1.2" fill="#fff"/><rect x="28" y="5.4" width="4.4" height="2.6" rx="1.2" fill="#fff"/><rect x="15.4" y="41.2" width="4" height="1.8" rx=".9" fill="#ff4d4d"/><rect x="28.6" y="41.2" width="4" height="1.8" rx=".9" fill="#ff4d4d"/></svg>` };
