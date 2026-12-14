/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        brand: {
          50:  'rgba(79,209,197,0.08)',
          100: 'rgba(79,209,197,0.15)',
          300: '#81e6d9',
          500: '#4FD1C5',
          600: '#4FD1C5',
          700: '#38b2ac',
          900: '#234e52',
        },
      },
    },
  },
  plugins: [],
}
