// Starting data, inserted into D1 on the first request to an empty database
export const SEED = {
  categories: [
    { id: 'cake', name: 'Cake', icon: '🎂' },
    { id: 'cupcake', name: 'Cupcakes', icon: '🧁' },
    { id: 'chocolate', name: 'Chocolate', icon: '🍫' },
    { id: 'cookies', name: 'Brownies & Cookies', icon: '🍪' },
    { id: 'others', name: 'Others', icon: '🍩' }
  ],
  users: [
    { id: 'u1', name: 'Demo Buyer', email: 'demo@cake.com', password: 'demo123', role: 'buyer', phone: '0123456789', address: '12 Jalan Bunga, Taman Indah, 50000 Kuala Lumpur' },
    { id: 'u2', name: 'CakeSell Owner', email: 'seller@cake.com', password: 'seller123', role: 'seller', shopId: 's1', phone: '0111111111', address: '' }
  ],
  shops: [
    { id: 's1', name: 'CakeSell', city: 'Kuala Lumpur', emoji: '🎂', rating: 5, followers: 0, joined: '2026', about: 'Freshly baked cakes, made to order.' }
  ],
  products: [],
  reviews: []
};
