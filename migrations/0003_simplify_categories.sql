-- Categories are now: cake, cupcake, chocolate, cookies, others.
-- Fold the old cake-type categories into "cake" so no product is left without a category.
UPDATE products SET cat = 'cake' WHERE cat IN ('birthday', 'wedding', 'cheesecake', 'fruit');
