package app

import "context"

type publicReadKey struct{}

// PublicRead restricts book reads to public histories within the request snapshot.
func PublicRead(ctx context.Context) context.Context {
	return context.WithValue(ctx, publicReadKey{}, true)
}

func (s *Service) readBookTx(ctx context.Context, bookID string, read func(ReadRepo) error) error {
	return s.store.ReadTx(ctx, func(repo ReadRepo) error {
		if ctx.Value(publicReadKey{}) == true {
			book, err := repo.GetBook(ctx, bookID)
			if err != nil {
				return err
			}
			if book.Visibility != "public" {
				return ErrNotFound
			}
		}
		return read(repo)
	})
}
