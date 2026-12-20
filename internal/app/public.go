package app

import "context"

type publicReadKey struct{}

// PublicRead restricts book reads to public histories within the request snapshot.
func PublicRead(ctx context.Context) context.Context {
	return context.WithValue(ctx, publicReadKey{}, true)
}

// IsPublicRead reports whether the context is restricted to anonymous public reads.
func IsPublicRead(ctx context.Context) bool {
	return ctx.Value(publicReadKey{}) == true
}

func (s *Service) readBookTx(ctx context.Context, bookID string, read func(ReadRepo, Book) error) error {
	return s.store.ReadTx(ctx, func(repo ReadRepo) error {
		book, err := repo.GetBook(ctx, bookID)
		if err != nil {
			return err
		}
		if ctx.Value(publicReadKey{}) == true && book.Visibility != "public" {
			return ErrNotFound
		}
		return read(repo, book)
	})
}
