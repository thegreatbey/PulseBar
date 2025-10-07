module.exports = {
  darkMode: 'class', // enable class-based dark mode
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  // Ensure dynamically generated classes are kept in the build
  safelist: [
    'bg-green-500',
    'bg-yellow-500',
    'bg-red-500',
  ],
  theme: {
    extend: {},
  },
  plugins: [],
};